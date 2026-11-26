import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:5055/api";
const ACCESS_CODE = __ENV.ACCESS_CODE || "LOAD99";

export const options = {
  scenarios: {
    simultaneous_submit: {
      executor: "per-vu-iterations",
      vus: 100,
      iterations: 1,
      maxDuration: "2m",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<2000"],
  },
};

export default function () {
  const roll = `K6B_${String(__VU).padStart(3, "0")}`;
  const headers = { "Content-Type": "application/json" };

  const joinRes = http.post(
    `${BASE_URL}/attempts/join/${ACCESS_CODE}`,
    JSON.stringify({
      candidateName: `Student ${roll}`,
      candidateRollNumber: roll,
      candidateYear: "3rd Year",
      candidateSection: "A",
      candidateBranch: "CSE",
    }),
    { headers }
  );
  const attemptId = joinRes.json("attemptId");
  if (!attemptId) return;

  http.post(`${BASE_URL}/attempts/${attemptId}/start`);
  sleep(1);

  // Fire duplicate simultaneous submit clicks to verify idempotency
  const res1 = http.post(`${BASE_URL}/attempts/${attemptId}/complete`);
  const res2 = http.post(`${BASE_URL}/attempts/${attemptId}/complete`);
  check(res1, { "submit1 200": (r) => r.status === 200 });
  check(res2, { "submit2 idempotent 200": (r) => r.status === 200 });
}
