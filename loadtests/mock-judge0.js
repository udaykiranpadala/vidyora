import http from "http";
import crypto from "crypto";

const PORT = parseInt(process.env.MOCK_JUDGE0_PORT, 10) || 2358;
const EXEC_DELAY_MS = parseInt(process.env.MOCK_JUDGE0_DELAY_MS, 10) || 200;
const RATE_LIMIT_RPS = parseInt(process.env.MOCK_JUDGE0_RATE_LIMIT_RPS, 10) || 0; // 0 = disabled

const submissionsStore = new Map();
let requestTimestamps = [];

const decodeB64 = (s) => {
  if (!s) return "";
  try {
    return Buffer.from(s, "base64").toString("utf8");
  } catch {
    return "";
  }
};

const encodeB64 = (s) => Buffer.from(s || "", "utf8").toString("base64");

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

  // Optional rate-limit simulation for testing 429 retry/backpressure
  if (RATE_LIMIT_RPS > 0) {
    const now = Date.now();
    requestTimestamps = requestTimestamps.filter((t) => now - t < 1000);
    if (requestTimestamps.length >= RATE_LIMIT_RPS) {
      res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "1" });
      return res.end(JSON.stringify({ message: "Simulated Judge0 rate limit" }));
    }
    requestTimestamps.push(now);
  }

  if (req.method === "POST" && url.pathname === "/submissions/batch") {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      try {
        const parsed = JSON.parse(body || "{}");
        const subs = Array.isArray(parsed.submissions) ? parsed.submissions : [];
        const tokens = subs.map((sub) => {
          const token = crypto.randomUUID();
          const source = decodeB64(sub.source_code);
          const expected = decodeB64(sub.expected_output).trim();
          const stdin = decodeB64(sub.stdin).trim();

          // Deterministic mock evaluation:
          // - If code contains "COMPILE_ERR", return status 6
          // - If code contains "WRONG_ANS", return status 4
          // - Otherwise simulate passing expected_output (or echoing stdin)
          const isCompileErr = source.includes("COMPILE_ERR");
          const isWrongAns = source.includes("WRONG_ANS");

          let status = { id: 3, description: "Accepted" };
          let stdout = expected || stdin || "OK";
          let compileOutput = "";

          if (isCompileErr) {
            status = { id: 6, description: "Compilation Error" };
            compileOutput = "SyntaxError: simulated compile error";
            stdout = "";
          } else if (isWrongAns) {
            status = { id: 4, description: "Wrong Answer" };
            stdout = "WRONG_OUTPUT";
          }

          submissionsStore.set(token, {
            readyAt: Date.now() + EXEC_DELAY_MS,
            result: {
              token,
              status_id: status.id,
              status,
              stdout: encodeB64(stdout),
              stderr: encodeB64(""),
              compile_output: encodeB64(compileOutput),
              time: "0.015",
              memory: 4096,
              exit_code: status.id === 3 ? 0 : 1,
            },
          });

          return { token };
        });

        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify(tokens));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ message: err.message }));
      }
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/submissions/batch") {
    const tokensParam = url.searchParams.get("tokens") || "";
    const tokens = tokensParam.split(",").filter(Boolean);
    const now = Date.now();

    const submissions = tokens.map((tok) => {
      const entry = submissionsStore.get(tok);
      if (!entry) {
        return { token: tok, status_id: 13, status: { id: 13, description: "Not Found" } };
      }
      if (now < entry.readyAt) {
        return { token: tok, status_id: 2, status: { id: 2, description: "Processing" } };
      }
      submissionsStore.delete(tok); // Prevent unbounded memory growth during load tests
      return entry.result;
    });

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ submissions }));
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ message: "Not found" }));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[MockJudge0] Listening on http://127.0.0.1:${PORT} (delay=${EXEC_DELAY_MS}ms, rateLimitRPS=${RATE_LIMIT_RPS})`);
});
