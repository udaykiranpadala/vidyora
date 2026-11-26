import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:5055/api";
const ACCESS_CODE = __ENV.ACCESS_CODE || "LOAD99";
const CODING_ID = __ENV.CODING_ID || "";

export const options = {
  scenarios: {
    coding_exam: {
      executor: "per-vu-iterations",
      vus: 30,
      iterations: 1,
      maxDuration: "3m",
    },
  },
};

export default function () {
  const roll = `K6C_${String(__VU).padStart(3, "0")}`;
  const headers = { "Content-Type": "application/json" };

  const joinRes = http.post(
    `${BASE_URL}/attempts/join/${ACCESS_CODE}`,
    JSON.stringify({
      candidateName: `Coder ${roll}`,
      candidateRollNumber: roll,
      candidateYear: "3rd Year",
      candidateSection: "B",
      candidateBranch: "CSE",
    }),
    { headers }
  );
  const attemptId = joinRes.json("attemptId");
  if (!attemptId) return;

  http.post(`${BASE_URL}/attempts/${attemptId}/start`);
  sleep(Math.random() * 2);

  const runRes = http.post(
    `${BASE_URL}/attempts/${attemptId}/run`,
    JSON.stringify({ questionId: CODING_ID, code: "print(input())", language: "python" }),
    { headers }
  );
  check(runRes, { "run 200 or 429": (r) => r.status === 200 || r.status === 429 });

  const subRes = http.post(
    `${BASE_URL}/attempts/${attemptId}/submit-answer`,
    JSON.stringify({
      questionId: CODING_ID,
      type: "coding",
      code: "print(input())",
      language: "python",
      timeTakenSeconds: 30,
      isDraft: false,
    }),
    { headers }
  );
  check(subRes, { "submit coding 200": (r) => r.status === 200 });
  check(http.post(`${BASE_URL}/attempts/${attemptId}/complete`), { "complete 200": (r) => r.status === 200 });
}
