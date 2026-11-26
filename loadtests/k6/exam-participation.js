import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:5055/api";
const ACCESS_CODE = __ENV.ACCESS_CODE || "LOAD99";
const MCQ_IDS = (__ENV.MCQ_IDS || "").split(",").filter(Boolean);

export const options = {
  scenarios: {
    normal_participation: {
      executor: "per-vu-iterations",
      vus: 100,
      iterations: 1,
      maxDuration: "5m",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<2000"],
  },
};

export default function () {
  const roll = `K6A_${String(__VU).padStart(3, "0")}`;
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
  check(joinRes, { "join 201": (r) => r.status === 201 });
  const attemptId = joinRes.json("attemptId");
  if (!attemptId) return;

  check(http.get(`${BASE_URL}/attempts/${attemptId}/lobby`), { "lobby 200": (r) => r.status === 200 });
  check(http.post(`${BASE_URL}/attempts/${attemptId}/start`), { "start 200": (r) => r.status === 200 });

  for (let i = 0; i < MCQ_IDS.length; i++) {
    const qRes = http.get(`${BASE_URL}/attempts/${attemptId}/question/${i}`);
    check(qRes, { "question 200": (r) => r.status === 200 });
    sleep(0.5 + Math.random());

    const ansRes = http.post(
      `${BASE_URL}/attempts/${attemptId}/submit-answer`,
      JSON.stringify({
        questionId: MCQ_IDS[i],
        type: "mcq",
        selectedOptionIndex: 0,
        timeTakenSeconds: 15,
        isDraft: false,
      }),
      { headers }
    );
    check(ansRes, { "save answer 200": (r) => r.status === 200 });
  }

  check(http.post(`${BASE_URL}/attempts/${attemptId}/complete`), {
    "complete 200": (r) => r.status === 200,
  });
}
