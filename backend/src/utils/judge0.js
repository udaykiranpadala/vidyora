import axios from "axios";
import http from "http";
import https from "https";
import { exec } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";

// Shared HTTP/HTTPS agents with Keep-Alive to prevent ephemeral port exhaustion under concurrency
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 25, keepAliveMsecs: 30000 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 25, keepAliveMsecs: 30000 });
const judge0Http = axios.create({ httpAgent, httpsAgent });

// Concurrency limiter / semaphore with bounded queue & queue wait timeout to protect Render RAM
class ExecutionLimiter {
  constructor(maxConcurrent = 4, maxQueue = 40, queueTimeoutMs = 20000) {
    this.maxConcurrent = maxConcurrent;
    this.maxQueue = maxQueue;
    this.queueTimeoutMs = queueTimeoutMs;
    this.active = 0;
    this.queue = [];
    this.totalCompleted = 0;
    this.totalRejected = 0;
    this.totalTimedOut = 0;
  }

  async acquire() {
    if (this.active < this.maxConcurrent) {
      this.active++;
      return () => this.release();
    }

    if (this.queue.length >= this.maxQueue) {
      this.totalRejected++;
      const err = new Error("Execution capacity reached. Server is currently grading other submissions. Please try again in a few seconds.");
      err.status = 429;
      err.code = "ERR_CONCURRENCY_LIMIT";
      throw err;
    }

    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null, settled: false };
      waiter.timer = setTimeout(() => {
        if (waiter.settled) return;
        waiter.settled = true;
        const idx = this.queue.indexOf(waiter);
        if (idx !== -1) this.queue.splice(idx, 1);
        this.totalTimedOut++;
        const err = new Error("Execution queue wait timed out under heavy load. Please retry in a few seconds.");
        err.status = 429;
        err.code = "ERR_CONCURRENCY_LIMIT";
        reject(err);
      }, this.queueTimeoutMs);

      this.queue.push(waiter);
    });
  }

  release() {
    this.totalCompleted++;
    while (this.queue.length > 0) {
      const next = this.queue.shift();
      if (next.settled) continue;
      next.settled = true;
      if (next.timer) clearTimeout(next.timer);
      next.resolve(() => this.release());
      return;
    }
    this.active = Math.max(0, this.active - 1);
  }

  getStatus() {
    return {
      active: this.active,
      queued: this.queue.length,
      maxConcurrent: this.maxConcurrent,
      maxQueue: this.maxQueue,
      totalCompleted: this.totalCompleted,
      totalRejected: this.totalRejected,
      totalTimedOut: this.totalTimedOut,
    };
  }
}

const limiter = new ExecutionLimiter(
  parseInt(process.env.MAX_CONCURRENT_EXECUTIONS, 10) || 4,
  parseInt(process.env.MAX_EXECUTION_QUEUE, 10) || 40,
  parseInt(process.env.MAX_EXECUTION_QUEUE_WAIT_MS, 10) || 20000
);

export const getExecutionStatus = () => limiter.getStatus();

const JUDGE0_LANGUAGE_MAP = {
  c: 50,
  cpp: 54,
  "c++": 54,
  cpp17: 54,
  cpp20: 54,
  java: 62,
  python: 71,
  py: 71,
  python3: 71,
  javascript: 63,
  js: 63,
  node: 63,
  go: 60,
  rust: 73,
};

const decodeBase64 = (str) => {
  if (!str) return "";
  try {
    return Buffer.from(str, "base64").toString("utf8");
  } catch (_) {
    return "";
  }
};

// Minimal zero-dependency ZIP archive builder (store method 0) for Judge0 additional_files
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  return table;
})();

const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
};

const buildZipBase64 = (files) => {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content } of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const dataBuf = Buffer.from(content, "utf8");
    const crc = crc32(dataBuf);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, dataBuf);
    centralParts.push(central);
    offset += local.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]).toString("base64");
};

const JAVA_MAIN_LAUNCHER = [
  "public class Main {",
  "    public static void main(String[] args) throws Exception {",
  "        solution.main(args);",
  "    }",
  "}",
  "",
].join("\n");

const buildJudge0SubmissionPayload = (sourceCode, languageId, testCase, options = {}) => {
  const sub = {
    language_id: languageId,
    stdin: Buffer.from(testCase.input || "").toString("base64"),
  };

  // For Java (language_id 62) with solution.java / class solution:
  // Ship student's exact untouched source as solution.java inside additional_files
  // and use Main.java as the thin JVM entry launcher calling solution.main(args).
  const isJava = languageId === 62;
  const hasMainClass = /\b(?:public\s+)?class\s+Main\b/.test(sourceCode);
  const hasSolutionClass = /\b(?:public\s+)?class\s+solution\b/.test(sourceCode);
  const isSolutionFile = options.fileName === "solution.java" || hasSolutionClass;

  if (isJava && isSolutionFile && !hasMainClass) {
    sub.source_code = Buffer.from(JAVA_MAIN_LAUNCHER).toString("base64");
    sub.additional_files = buildZipBase64([
      { name: "solution.java", content: sourceCode },
    ]);
  } else {
    sub.source_code = Buffer.from(sourceCode).toString("base64");
  }

  if (
    testCase.expectedOutput !== undefined &&
    testCase.expectedOutput !== null &&
    testCase.expectedOutput !== ""
  ) {
    sub.expected_output = Buffer.from(testCase.expectedOutput).toString("base64");
  }
  return sub;
};

// Circuit-breaker tracking for local Judge0 instance
let localJudge0UnreachableUntil = 0;
const LOCAL_PROBE_COOLDOWN_MS = 5 * 60 * 1000; // 5-minute cool-down when local instance is offline

const resolveProviderUrl = () => {
  const configured = (process.env.JUDGE0_API_URL || "").trim().replace(/\/+$/, "");
  const isLocalhost = !configured || configured.includes("localhost") || configured.includes("127.0.0.1");

  // On Render/Production without a remote Judge0 URL, or when localhost is in cool-down:
  if (isLocalhost) {
    const isCoolingDown = Date.now() < localJudge0UnreachableUntil;
    const isProductionOnRender = process.env.NODE_ENV === "production" && !process.env.FORCE_LOCAL_JUDGE0;

    if (isCoolingDown || isProductionOnRender) {
      return {
        url: "https://ce.judge0.com",
        isPublicCloud: true,
      };
    }
  }

  return {
    url: configured || "http://localhost:2358",
    isPublicCloud: false,
  };
};

// Sandboxed local runner for offline local development only (disabled in production on Render)
const runLocallyFallback = async (sourceCode, language, testCases) => {
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_LOCAL_EXECUTION !== "true") {
    throw new Error("Code execution service is temporarily unavailable. Please retry in a few moments.");
  }

  const normLang = (language || "").toLowerCase().trim();
  const results = [];
  let totalPointsEarned = 0;
  let compileError = null;

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "vidyora-exec-"));

  try {
    for (let i = 0; i < testCases.length; i++) {
      const testCase = testCases[i];
      const inputStr = testCase.input || "";
      const expectedStr = (testCase.expectedOutput || "").trim();

      let cmd = "";
      let fileExt = "";

      if (normLang === "python" || normLang === "py" || normLang === "python3") {
        fileExt = "py";
        const filePath = path.join(tempDir, `script_${i}.${fileExt}`);
        fs.writeFileSync(filePath, sourceCode);
        cmd = `python "${filePath}"`;
      } else if (normLang === "javascript" || normLang === "js" || normLang === "node") {
        fileExt = "js";
        const filePath = path.join(tempDir, `script_${i}.${fileExt}`);
        fs.writeFileSync(filePath, sourceCode);
        cmd = `node "${filePath}"`;
      } else {
        throw new Error(`Compiler runner for '${language}' is not available locally.`);
      }

      // Safe stripped environment to prevent arbitrary user scripts from reading MONGO_URI, JWT_SECRET, etc.
      const safeEnv = {
        PATH: process.env.PATH || "",
        TEMP: os.tmpdir(),
        TMP: os.tmpdir(),
      };

      const { stdout, stderr, code } = await new Promise((resolve) => {
        const child = exec(
          cmd,
          {
            timeout: 4000,
            maxBuffer: 64 * 1024, // 64KB max output buffer
            env: safeEnv,
          },
          (error, stdoutStr, stderrStr) => {
            resolve({
              stdout: stdoutStr || "",
              stderr: stderrStr || (error ? error.message : ""),
              code: error ? error.code || 1 : 0,
            });
          }
        );

        if (inputStr) {
          try {
            child.stdin.write(inputStr);
          } catch (_) {}
        }
        try {
          child.stdin.end();
        } catch (_) {}
      });

      const actualStdout = stdout.trim();
      const passed = code === 0 && actualStdout === expectedStr;
      const pointsEarned = passed ? testCase.points || 0 : 0;
      totalPointsEarned += pointsEarned;

      results.push({
        passed,
        pointsEarned,
        stdout,
        stderr,
        compileOutput: stderr,
        status: {
          id: code === 0 ? (passed ? 3 : 4) : 11,
          description: code === 0 ? (passed ? "Accepted" : "Wrong Answer") : "Runtime Error",
        },
        time: 0.05,
        memory: 1024,
        exit_code: code,
        input: inputStr,
        expectedOutput: testCase.expectedOutput || "",
      });
    }

    return { results, totalPointsEarned, compileError };
  } finally {
    // Guaranteed temporary directory removal
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (_) {}
  }
};

export const runAgainstTestCases = async (sourceCode, language, testCases, options = {}) => {
  // 1. Pre-flight input validation
  const normalizedLang = (language || "").toLowerCase().trim();
  const languageId = JUDGE0_LANGUAGE_MAP[normalizedLang];

  if (!languageId) {
    throw new Error(`Unsupported language: '${language}'. Supported languages: C, C++, Java, Python, JavaScript.`);
  }

  const cases = Array.isArray(testCases) ? testCases : [];
  if (cases.length === 0) {
    return { results: [], totalPointsEarned: 0, compileError: null };
  }

  // Early exit for empty or whitespace-only code (prevents HTTP 422 "can't be blank" from Judge0)
  if (!sourceCode || !sourceCode.trim()) {
    return {
      results: cases.map((tc) => ({
        passed: false,
        pointsEarned: 0,
        stdout: "",
        stderr: "No code provided to execute.",
        compileOutput: "No code provided to execute.",
        status: { id: 11, description: "Runtime Error (No Code)" },
        time: 0,
        memory: 0,
        exit_code: 1,
        input: tc.input || "",
        expectedOutput: tc.expectedOutput || "",
      })),
      totalPointsEarned: 0,
      compileError: "No code provided to execute.",
    };
  }

  // Acquire concurrency token
  const releaseLimiter = await limiter.acquire();

  try {
    return await executeBounded(sourceCode, languageId, cases, language, options);
  } finally {
    releaseLimiter();
  }
};

const executeBounded = async (sourceCode, languageId, testCases, rawLanguageName, options = {}) => {
  // Cap batch submissions to 20 (Judge0 batch size ceiling)
  const boundedTestCases = testCases.slice(0, 20);

  const submissions = boundedTestCases.map((tc) =>
    buildJudge0SubmissionPayload(sourceCode, languageId, tc, options)
  );

  const apiKey = (process.env.JUDGE0_API_KEY || "").trim();
  const baseHeaders = { "Content-Type": "application/json" };
  if (apiKey && apiKey !== "leave_blank_for_now") {
    baseHeaders["X-RapidAPI-Key"] = apiKey;
  }

  const { url: primaryUrl, isPublicCloud } = resolveProviderUrl();

  let activeApiUrl = primaryUrl;
  let activeHeaders = { ...baseHeaders };
  if (!isPublicCloud && apiKey) {
    try {
      activeHeaders["X-RapidAPI-Host"] = new URL(activeApiUrl).hostname;
    } catch (_) {}
  }

  let postRes;
  const maxPostRetries = 2;

  const postWithRetry = async (url, headers, timeoutMs) => {
    for (let attempt = 0; attempt <= maxPostRetries; attempt++) {
      try {
        return await judge0Http.post(
          `${url}/submissions/batch?base64_encoded=true`,
          { submissions },
          { headers, timeout: timeoutMs }
        );
      } catch (err) {
        const status = err.response?.status;
        if ((status === 429 || status === 503) && attempt < maxPostRetries) {
          const retryAfter = parseInt(err.response?.headers?.["retry-after"], 10);
          const backoffMs = Math.min(
            4000,
            (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 700 * (attempt + 1)) +
              Math.floor(Math.random() * 250)
          );
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        throw err;
      }
    }
  };

  const make429Error = () => {
    const rateErr = new Error("Compiler provider rate limit reached. Please retry in a few seconds.");
    rateErr.status = 429;
    rateErr.code = "ERR_UPSTREAM_RATE_LIMIT";
    return rateErr;
  };

  try {
    postRes = await postWithRetry(activeApiUrl, activeHeaders, 8000);
  } catch (err) {
    // Check for HTTP 422 Client Validation Error
    if (err.response && err.response.status === 422) {
      const safeDetail = typeof err.response.data === "object" ? JSON.stringify(err.response.data) : String(err.response.data);
      console.warn(`[Judge0] Rejected submission payload with HTTP 422: ${safeDetail.slice(0, 150)}`);
      return {
        results: boundedTestCases.map((tc) => ({
          passed: false,
          pointsEarned: 0,
          stdout: "",
          stderr: "Submission rejected by compiler engine (HTTP 422). Check code format and language selection.",
          compileOutput: "Submission parameters unprocessable (HTTP 422).",
          status: { id: 13, description: "Unprocessable Submission" },
          time: 0,
          memory: 0,
          exit_code: 1,
          input: tc.input || "",
          expectedOutput: tc.expectedOutput || "",
        })),
        totalPointsEarned: 0,
        compileError: "Submission parameters unprocessable (HTTP 422).",
      };
    }

    // Do NOT treat upstream 429 rate-limit as unreachable host
    if (err.response && err.response.status === 429) {
      throw make429Error();
    }

    // If active URL was local and failed (connection error), switch to public Judge0 cloud engine
    if (!activeApiUrl.includes("ce.judge0.com")) {
      console.warn(`Local Judge0 at ${activeApiUrl} unreachable. Enabling 5-minute cooldown and switching to Public Judge0 (ce.judge0.com)...`);
      localJudge0UnreachableUntil = Date.now() + LOCAL_PROBE_COOLDOWN_MS;
      activeApiUrl = "https://ce.judge0.com";
      activeHeaders = { "Content-Type": "application/json" };

      try {
        postRes = await postWithRetry("https://ce.judge0.com", activeHeaders, 10000);
      } catch (cloudErr) {
        if (cloudErr.response && cloudErr.response.status === 422) {
          console.warn("[Judge0 Public] Returned 422. Returning controlled error.");
          return {
            results: boundedTestCases.map((tc) => ({
              passed: false,
              pointsEarned: 0,
              stdout: "",
              stderr: "Submission rejected by compiler engine (HTTP 422).",
              compileOutput: "Submission rejected (HTTP 422).",
              status: { id: 13, description: "Unprocessable Submission" },
              time: 0,
              memory: 0,
              exit_code: 1,
              input: tc.input || "",
              expectedOutput: tc.expectedOutput || "",
            })),
            totalPointsEarned: 0,
            compileError: "Submission parameters unprocessable (HTTP 422).",
          };
        }
        if (cloudErr.response && cloudErr.response.status === 429) {
          throw make429Error();
        }

        console.warn(`Public Judge0 failed (${cloudErr.message}). Attempting safe fallback...`);
        return await runLocallyFallback(sourceCode, rawLanguageName, boundedTestCases);
      }
    } else {
      console.warn(`Public Judge0 connection failed: ${err.message}. Attempting safe fallback...`);
      return await runLocallyFallback(sourceCode, rawLanguageName, boundedTestCases);
    }
  }

  const rawBatchData = postRes?.data;
  const submissionTokens = Array.isArray(rawBatchData)
    ? rawBatchData.map((s) => s.token).filter(Boolean)
    : (rawBatchData?.submissions || []).map((s) => s.token).filter(Boolean);

  if (!submissionTokens || submissionTokens.length === 0) {
    throw new Error("Failed to retrieve execution tokens from compiler service.");
  }

  // 2. Bounded polling with strict finite wall-clock budget (max 15 attempts or 22s)
  let allFinished = false;
  let pollResults = [];
  let attempts = 0;
  const maxAttempts = 15;
  const pollDeadline = Date.now() + 22000;
  let pollDelayMs = 600;

  while (!allFinished && attempts < maxAttempts && Date.now() < pollDeadline) {
    attempts++;
    try {
      const getRes = await judge0Http.get(`${activeApiUrl}/submissions/batch`, {
        params: {
          tokens: submissionTokens.join(","),
          base64_encoded: "true",
          fields: "status_id,status,stdout,stderr,compile_output,time,memory,exit_code",
        },
        headers: activeHeaders,
        timeout: 6000,
      });

      const subs = Array.isArray(getRes.data)
        ? getRes.data
        : (getRes.data?.submissions || []);

      pollResults = subs;

      // Status ID 1 = In Queue, Status ID 2 = Processing. If all > 2, finished.
      allFinished = subs.length > 0 && subs.every(
        (sub) => sub && ((sub.status_id && sub.status_id > 2) || (sub.status && sub.status.id > 2))
      );

      if (!allFinished) {
        await new Promise((resolve) => setTimeout(resolve, pollDelayMs));
        pollDelayMs = Math.min(2000, pollDelayMs + 250);
      }
    } catch (pollErr) {
      if (attempts >= maxAttempts || Date.now() >= pollDeadline) break;
      const is429 = pollErr.response?.status === 429;
      await new Promise((resolve) => setTimeout(resolve, is429 ? 2000 : 1000));
    }
  }

  if (!allFinished && pollResults.length === 0) {
    throw new Error("Code execution timed out. Please try running again.");
  }

  // 3. Process execution results safely
  const results = [];
  let totalPointsEarned = 0;
  let compileError = null;

  for (let i = 0; i < boundedTestCases.length; i++) {
    const testCase = boundedTestCases[i];
    const sub = pollResults[i];

    if (!sub) {
      results.push({
        passed: false,
        pointsEarned: 0,
        stdout: "",
        stderr: "No result returned for this test case.",
        compileOutput: "",
        status: { id: 13, description: "Internal Error" },
        time: 0,
        memory: 0,
        exit_code: 1,
        input: testCase.input || "",
        expectedOutput: testCase.expectedOutput || "",
      });
      continue;
    }

    const decodedStdout = decodeBase64(sub.stdout);
    const decodedStderr = decodeBase64(sub.stderr);
    const decodedCompileOutput = decodeBase64(sub.compile_output);

    // Compilation Error (ID 6)
    const isCompileError = sub.status_id === 6 || (sub.status && sub.status.id === 6);
    if (isCompileError && !compileError) {
      compileError = decodedCompileOutput || decodedStderr || "Compilation Error";
    }

    // Accepted (ID 3)
    const passed = sub.status_id === 3 || (sub.status && sub.status.id === 3);
    const pointsEarned = passed ? testCase.points || 0 : 0;
    totalPointsEarned += pointsEarned;

    results.push({
      passed,
      pointsEarned,
      stdout: decodedStdout,
      stderr: decodedStderr,
      compileOutput: decodedCompileOutput,
      status: sub.status || { id: sub.status_id, description: passed ? "Accepted" : "Failed" },
      time: sub.time ? parseFloat(sub.time) : 0,
      memory: sub.memory || 0,
      exit_code: sub.exit_code ?? 0,
      input: testCase.input || "",
      expectedOutput: testCase.expectedOutput || "",
    });
  }

  return { results, totalPointsEarned, compileError };
};