import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:5055/api";
const ACCESS_CODE = __ENV.ACCESS_CODE || "LOAD99";
const MCQ_IDS = (__ENV.MCQ_IDS || "").split(",").filter(Boolean);

export const options = {
  stages: [
    { duration: "15s", target: 10 },
    { duration: "15s", target: 25 },
    { duration: "20s", target: 50 },
    { duration: "20s", target: 75 },
    { duration: "30s", target: 100 },
    { duration: "20s", target: 125 },
    { duration: "30s", target: 150 },
    { duration: "15s", target: 0 },
  ],
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<2000"],
  },
};

export default function () {
  const roll = `K6S_${__VU}_${__ITER}`;
  const headers = { "Content-Type": "application/json" };

  const joinRes = http.post(
    `${BASE_URL}/attempts/join/${ACCESS_CODE}`,
    JSON.stringify({
      candidateName: `Stress ${roll}`,
      candidateRollNumber: roll,
      candidateYear: "3rd Year",
      candidateSection: "A",
      candidateBranch: "CSE",
    }),
    { headers }
  );
  check(joinRes, { "join ok": (r) => r.status === 201 });
  const attemptId = joinRes.json("attemptId");
  if (!attemptId) return;

  http.get(`${BASE_URL}/attempts/${attemptId}/lobby`);
  http.post(`${BASE_URL}/attempts/${attemptId}/start`);

  if (MCQ_IDS.length > 0) {
    http.get(`${BASE_URL}/attempts/${attemptId}/question/0`);
    sleep(0.5);
    http.post(
      `${BASE_URL}/attempts/${attemptId}/submit-answer`,
      JSON.stringify({
        questionId: MCQ_IDS[0],
        type: "mcq",
        selectedOptionIndex: 0,
        timeTakenSeconds: 10,
        isDraft: false,
      }),
      { headers }
    );
  }

  http.post(`${BASE_URL}/attempts/${attemptId}/complete`);
  sleep(1);
}
