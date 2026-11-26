import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = __ENV.BASE_URL || "http://127.0.0.1:5055/api";
const ACCESS_CODE = __ENV.ACCESS_CODE || "LOAD99";
const EXAM_ID = __ENV.EXAM_ID || "";
const ORG_TOKEN = __ENV.ORG_TOKEN || "";

export const options = {
  scenarios: {
    organizer_monitoring: {
      executor: "constant-vus",
      vus: 5,
      duration: "30s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<2000"],
  },
};

export default function () {
  const headers = { Authorization: `Bearer ${ORG_TOKEN}` };
  check(http.get(`${BASE_URL}/exams`, { headers }), { "exams 200": (r) => r.status === 200 });
  check(http.get(`${BASE_URL}/exams/${EXAM_ID}/results?summary=1`, { headers }), {
    "results summary 200": (r) => r.status === 200,
  });
  check(http.get(`${BASE_URL}/exams/${EXAM_ID}/results?page=1&limit=25`, { headers }), {
    "results page 200": (r) => r.status === 200,
  });
  check(http.get(`${BASE_URL}/public/leaderboard/${ACCESS_CODE}`), {
    "leaderboard 200": (r) => r.status === 200,
  });
  sleep(1);
}
