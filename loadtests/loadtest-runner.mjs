import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
import { seedLoadTestData, getTestMongoUri } from "./seed-test-data.js";
import { verifyIntegrity } from "./verify-integrity.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_PORT = 5055;
const JUDGE0_PORT = 2359;
const BASE_URL = `http://127.0.0.1:${BACKEND_PORT}/api`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)));
  return Math.round(sorted[idx] * 100) / 100;
}

function summarizeLatencies(latencies, errors, totalRequests, durationMs) {
  const sorted = [...latencies].sort((a, b) => a - b);
  const avg = sorted.length
    ? Math.round((sorted.reduce((a, b) => a + b, 0) / sorted.length) * 100) / 100
    : 0;
  return {
    requests: totalRequests,
    errors,
    errorRatePct: totalRequests ? Math.round((errors / totalRequests) * 10000) / 100 : 0,
    rps: Math.round((totalRequests / (durationMs / 1000)) * 100) / 100,
    avgMs: avg,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    p99Ms: percentile(sorted, 0.99),
    maxMs: sorted.length ? Math.round(sorted[sorted.length - 1] * 100) / 100 : 0,
  };
}

async function timedFetch(url, options = {}) {
  const start = performance.now();
  try {
    const res = await fetch(url, options);
    const text = await res.text();
    const ms = performance.now() - start;
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { ok: res.ok, status: res.status, ms, data: json };
  } catch (err) {
    return { ok: false, status: 0, ms: performance.now() - start, error: err.message };
  }
}

async function waitForHealth(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {}
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function sampleHealth(samples) {
  const res = await timedFetch(`${BASE_URL}/health`);
  if (res.ok && res.data) {
    samples.push({
      ts: Date.now(),
      rssMB: res.data.memoryMB?.rss,
      heapUsedMB: res.data.memoryMB?.heapUsed,
      externalMB: res.data.memoryMB?.external,
      activeReqs: res.data.requests?.active,
      execActive: res.data.execution?.active,
      execQueued: res.data.execution?.queued,
    });
  }
}

// Scenario A & E helper: Run N concurrent virtual students through realistic or stress exam flow
async function runStudentParticipation(seed, count, prefix, includeSubmit = true, { staggerMs = 1200, thinkMinMs = 50, thinkMaxMs = 150 } = {}) {
  const latencies = [];
  let errors = 0;
  let totalRequests = 0;
  const attemptIds = [];
  const startAll = performance.now();

  const record = (r) => {
    totalRequests++;
    latencies.push(r.ms);
    if (!r.ok) errors++;
  };

  await Promise.all(
    Array.from({ length: count }, async (_, i) => {
      await sleep(Math.random() * staggerMs);
      const roll = `${prefix}_${String(i + 1).padStart(3, "0")}`;

      const joinRes = await timedFetch(`${BASE_URL}/attempts/join/${seed.accessCode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateName: `Student ${roll}`,
          candidateRollNumber: roll,
          candidateYear: "3rd Year",
          candidateSection: "A",
          candidateBranch: "CSE",
        }),
      });
      record(joinRes);
      const attemptId = joinRes.data?.attemptId;
      if (!attemptId) return;
      attemptIds.push(attemptId);

      // Concurrent double-join race check on first 10 students to verify 0 duplicate attempts
      if (i < 10) {
        const dupJoin = await timedFetch(`${BASE_URL}/attempts/join/${seed.accessCode}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            candidateName: `Student ${roll}`,
            candidateRollNumber: roll,
            candidateYear: "3rd Year",
            candidateSection: "A",
            candidateBranch: "CSE",
          }),
        });
        record(dupJoin);
      }

      record(await timedFetch(`${BASE_URL}/attempts/${attemptId}/lobby`));
      record(
        await timedFetch(`${BASE_URL}/attempts/${attemptId}/start`, {
          method: "POST",
        })
      );

      // Load and answer all 5 MCQs with configurable thinking pauses
      for (let qIdx = 0; qIdx < seed.mcqIds.length; qIdx++) {
        record(await timedFetch(`${BASE_URL}/attempts/${attemptId}/question/${qIdx}`));
        await sleep(thinkMinMs + Math.random() * (thinkMaxMs - thinkMinMs));

        // Simulate concurrent autosave + Save & Next on student 0..4 to stress atomic array updates
        if (i < 5 && qIdx === 0) {
          const [draftRes, saveRes] = await Promise.all([
            timedFetch(`${BASE_URL}/attempts/${attemptId}/submit-answer`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                questionId: seed.mcqIds[qIdx],
                type: "mcq",
                selectedOptionIndex: 0,
                timeTakenSeconds: 10,
                isDraft: true,
              }),
            }),
            timedFetch(`${BASE_URL}/attempts/${attemptId}/submit-answer`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                questionId: seed.mcqIds[qIdx],
                type: "mcq",
                selectedOptionIndex: 0,
                timeTakenSeconds: 12,
                isDraft: false,
              }),
            }),
          ]);
          record(draftRes);
          record(saveRes);
        } else {
          record(
            await timedFetch(`${BASE_URL}/attempts/${attemptId}/submit-answer`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                questionId: seed.mcqIds[qIdx],
                type: "mcq",
                selectedOptionIndex: 0,
                timeTakenSeconds: 15,
                isDraft: false,
              }),
            })
          );
        }
      }

      if (includeSubmit) {
        record(
          await timedFetch(`${BASE_URL}/attempts/${attemptId}/complete`, {
            method: "POST",
          })
        );
      }
    })
  );

  return {
    metrics: summarizeLatencies(latencies, errors, totalRequests, performance.now() - startAll),
    attemptIds,
  };
}

// Scenario B: 100 students submitting simultaneously within a tight burst window (plus duplicate clicks)
async function runSimultaneousSubmissionSpike(attemptIds) {
  const latencies = [];
  let errors = 0;
  let totalRequests = 0;
  const startAll = performance.now();

  await Promise.all(
    attemptIds.map(async (attemptId, idx) => {
      // Burst all 100 within 1.5s, and fire duplicate submit on first 20 students
      await sleep(Math.random() * 1500);
      const calls = [
        timedFetch(`${BASE_URL}/attempts/${attemptId}/complete`, { method: "POST" }),
      ];
      if (idx < 20) {
        calls.push(
          timedFetch(`${BASE_URL}/attempts/${attemptId}/complete`, { method: "POST" })
        );
      }
      const results = await Promise.all(calls);
      for (const r of results) {
        totalRequests++;
        latencies.push(r.ms);
        if (!r.ok) errors++;
      }
    })
  );

  return summarizeLatencies(latencies, errors, totalRequests, performance.now() - startAll);
}

// Scenario C: Concurrent coding Run + Submit against bounded Judge0 queue
async function runCodingExamTest(seed, count) {
  const latencies = [];
  let errors = 0;
  let rateLimited429 = 0;
  let totalRequests = 0;
  const startAll = performance.now();

  await Promise.all(
    Array.from({ length: count }, async (_, i) => {
      await sleep(Math.random() * 2000);
      const roll = `CODE_${String(i + 1).padStart(3, "0")}`;
      const joinRes = await timedFetch(`${BASE_URL}/attempts/join/${seed.accessCode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateName: `Coder ${roll}`,
          candidateRollNumber: roll,
          candidateYear: "3rd Year",
          candidateSection: "B",
          candidateBranch: "CSE",
        }),
      });
      totalRequests++;
      latencies.push(joinRes.ms);
      if (!joinRes.ok) {
        errors++;
        return;
      }
      const attemptId = joinRes.data.attemptId;

      await timedFetch(`${BASE_URL}/attempts/${attemptId}/start`, { method: "POST" });

      // Run code on Coding Q1
      const runRes = await timedFetch(`${BASE_URL}/attempts/${attemptId}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          questionId: seed.codingIds[0],
          code: "print(input())",
          language: "python",
        }),
      });
      totalRequests++;
      latencies.push(runRes.ms);
      if (runRes.status === 429) rateLimited429++;
      else if (!runRes.ok) errors++;

      // Save coding answer (draft + final submit)
      const saveCodeRes = await timedFetch(`${BASE_URL}/attempts/${attemptId}/submit-answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          questionId: seed.codingIds[0],
          type: "coding",
          code: "print(input())",
          language: "python",
          timeTakenSeconds: 45,
          isDraft: false,
        }),
      });
      totalRequests++;
      latencies.push(saveCodeRes.ms);
      if (!saveCodeRes.ok) errors++;

      const compRes = await timedFetch(`${BASE_URL}/attempts/${attemptId}/complete`, {
        method: "POST",
      });
      totalRequests++;
      latencies.push(compRes.ms);
      if (!compRes.ok) errors++;
    })
  );

  return {
    ...summarizeLatencies(latencies, errors, totalRequests, performance.now() - startAll),
    rateLimited429,
  };
}

// Scenario D: Organizer monitoring endpoints under active load
async function runOrganizerMonitoringTest(seed, iterations = 40) {
  const latencies = [];
  let errors = 0;
  let totalRequests = 0;
  const startAll = performance.now();

  const headers = { Authorization: `Bearer ${seed.organizerToken}` };

  await Promise.all(
    Array.from({ length: iterations }, async (_, i) => {
      await sleep((i % 10) * 150);
      const endpoints = [
        timedFetch(`${BASE_URL}/exams`, { headers }),
        timedFetch(`${BASE_URL}/exams/${seed.examId}/results?summary=1`, { headers }),
        timedFetch(`${BASE_URL}/exams/${seed.examId}/results?page=1&limit=25&status=all`, { headers }),
        timedFetch(`${BASE_URL}/public/leaderboard/${seed.accessCode}`),
      ];
      const results = await Promise.all(endpoints);
      for (const r of results) {
        totalRequests++;
        latencies.push(r.ms);
        if (!r.ok) errors++;
      }
    })
  );

  return summarizeLatencies(latencies, errors, totalRequests, performance.now() - startAll);
}

async function main() {
  console.log("=== Vidyora Automated Concurrency & Load Test Suite ===");
  const mockJudge0 = spawn("node", [path.join(__dirname, "mock-judge0.js")], {
    env: { ...process.env, MOCK_JUDGE0_PORT: String(JUDGE0_PORT), MOCK_JUDGE0_DELAY_MS: "150" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const backendEnv = {
    ...process.env,
    PORT: String(BACKEND_PORT),
    MONGO_URI: getTestMongoUri(),
    JUDGE0_API_URL: `http://127.0.0.1:${JUDGE0_PORT}`,
    NODE_ENV: "development",
    MAX_CONCURRENT_EXECUTIONS: "5",
    MAX_EXECUTION_QUEUE: "50",
  };

  const backend = spawn("node", ["src/server.js"], {
    cwd: path.resolve(__dirname, "../backend"),
    env: backendEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });

  backend.stdout.on("data", (d) => process.stdout.write(`[Backend] ${d}`));
  backend.stderr.on("data", (d) => process.stderr.write(`[Backend ERR] ${d}`));

  try {
    const baselineHealth = await waitForHealth(`${BASE_URL}/health`);
    console.log("Baseline Health:", JSON.stringify(baselineHealth));

    const healthSamples = [];
    const sampler = setInterval(() => sampleHealth(healthSamples), 1000);

    // 1. Progressive Stress Test (10 -> 25 -> 50 -> 75 -> 100 -> 125 -> 150)
    const stressLevels = [10, 25, 50, 75, 100, 125, 150];
    const stressResults = [];
    for (const lvl of stressLevels) {
      const seed = await seedLoadTestData();
      console.log(`\n[Test E - Stress ${lvl} VUs] Running...`);
      const res = await runStudentParticipation(seed, lvl, `STRESS${lvl}`, true);
      const integrity = await verifyIntegrity(seed.examId, lvl, 5, 50);
      await sampleHealth(healthSamples);
      stressResults.push({ concurrency: lvl, ...res.metrics, integrityPassed: integrity.passed });
      console.log(`Stress ${lvl} VUs:`, JSON.stringify(res.metrics), "Integrity:", integrity.passed);
    }

    // 2. Test A + B: 100 students realistic participation (staggered 8s join, 800-1600ms think time) -> simultaneous submission spike
    const seedAB = await seedLoadTestData();
    console.log("\n[Test A] 100 concurrent active students (realistic staggered participation)...");
    const testA = await runStudentParticipation(seedAB, 100, "TESTA", false, {
      staggerMs: 8000,
      thinkMinMs: 800,
      thinkMaxMs: 1600,
    });
    console.log("Test A Metrics:", JSON.stringify(testA.metrics));

    console.log("\n[Test B] 100 students simultaneous submission burst (+20 duplicates)...");
    const testB = await runSimultaneousSubmissionSpike(testA.attemptIds);
    const integrityAB = await verifyIntegrity(seedAB.examId, 100, 5, 50);
    console.log("Test B Metrics:", JSON.stringify(testB));
    console.log("Test A+B DB Integrity:", JSON.stringify(integrityAB));

    // 3. Test C: Concurrent Coding Execution (30 concurrent coders running & submitting)
    const seedC = await seedLoadTestData();
    console.log("\n[Test C] 30 concurrent coding students against Mock Judge0...");
    const testC = await runCodingExamTest(seedC, 30);
    await sleep(2000); // Allow any deferred background grading tasks to drain
    const integrityC = await verifyIntegrity(seedC.examId, 30, 0, 25);
    console.log("Test C Metrics:", JSON.stringify(testC));
    console.log("Test C DB Integrity:", JSON.stringify(integrityC));

    // 4. Test D: Organizer Monitoring under concurrent student load
    const seedD = await seedLoadTestData();
    console.log("\n[Test D] Organizer monitoring concurrently with 100 active students...");
    const [studentLoad, orgMetrics] = await Promise.all([
      runStudentParticipation(seedD, 100, "TESTD", true),
      runOrganizerMonitoringTest(seedD, 30),
    ]);
    console.log("Test D Organizer Metrics:", JSON.stringify(orgMetrics));
    console.log("Test D Student Metrics:", JSON.stringify(studentLoad.metrics));

    clearInterval(sampler);
    const endHealth = await waitForHealth(`${BASE_URL}/health`);

    const peakRss = Math.max(...healthSamples.map((s) => s.rssMB || 0), endHealth.memoryMB.rss);
    const peakHeap = Math.max(...healthSamples.map((s) => s.heapUsedMB || 0), endHealth.memoryMB.heapUsed);

    console.log("\n=== FINAL LOAD TEST SUMMARY ===");
    console.log(
      JSON.stringify(
        {
          baselineMemoryMB: baselineHealth.memoryMB,
          endMemoryMB: endHealth.memoryMB,
          peakMemoryMB: { rss: peakRss, heapUsed: peakHeap },
          stressProgression: stressResults,
          testA: testA.metrics,
          testB,
          integrityAB,
          testC,
          integrityC,
          testD: orgMetrics,
        },
        null,
        2
      )
    );
  } finally {
    backend.kill("SIGTERM");
    mockJudge0.kill("SIGTERM");
  }
}

main().catch((err) => {
  console.error("Load test failed:", err);
  process.exit(1);
});
