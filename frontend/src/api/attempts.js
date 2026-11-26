import axios from "axios";

// Use Vercel environment variable in production, localhost in development
const publicApi = axios.create({
  baseURL: import.meta.env.VITE_API_URL || "http://localhost:5000/api",
  timeout: 15000,
});

export const attemptApi = {
  join: (accessCode, data) => publicApi.post(`/attempts/join/${accessCode}`, data),
  getLobby: (attemptId) => publicApi.get(`/attempts/${attemptId}/lobby`),
  start: (attemptId) => publicApi.post(`/attempts/${attemptId}/start`),
  getQuestion: (attemptId, index) =>
    publicApi.get(`/attempts/${attemptId}/question/${index}`),
  runCode: (attemptId, data) =>
    publicApi.post(`/attempts/${attemptId}/run`, data, { timeout: 35000 }),
  submitAnswer: (attemptId, data) =>
    publicApi.post(`/attempts/${attemptId}/submit-answer`, data, { timeout: 35000 }),
  complete: (attemptId) =>
    publicApi.post(`/attempts/${attemptId}/complete`, null, { timeout: 35000 }),
  logEvent: (attemptId, eventType) =>
    publicApi.post(`/attempts/${attemptId}/log-event`, { eventType }),
  getLeaderboard: (accessCode) =>
    publicApi.get(`/public/leaderboard/${accessCode}`),
};