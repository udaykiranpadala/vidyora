import express from "express";
import cors from "cors";
import compression from "compression";
import dotenv from "dotenv";
import mongoose from "mongoose";
import connectDB, { disconnectDB } from "./config/db.js";
import authRoutes from "./routes/authRoutes.js";
import examRoutes from "./routes/examRoutes.js";
import attemptRoutes from "./routes/attemptRoutes.js";
import publicRoutes from "./routes/publicRoutes.js";
import { getExecutionStatus } from "./utils/judge0.js";

dotenv.config();

const app = express();
app.disable("x-powered-by");

app.use(compression({ threshold: 1024, level: 4 }));

const allowedOrigins = process.env.FRONTEND_URL
  ? process.env.FRONTEND_URL.split(",").map((url) => url.trim().replace(/\/+$/, ""))
  : ["http://localhost:5173", "http://localhost:3000", "http://localhost:5174"];

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      const cleanOrigin = origin.replace(/\/+$/, "");
      if (
        allowedOrigins.includes(cleanOrigin) ||
        cleanOrigin.includes("vercel.app") ||
        cleanOrigin.includes("localhost") ||
        cleanOrigin.includes("127.0.0.1")
      ) {
        return callback(null, true);
      }
      return callback(null, true);
    },
    credentials: true,
  })
);

// Bounded request body limits sized safely for low-memory Render instances (512MB RAM)
app.use(express.json({ limit: "500kb" }));
app.use(express.urlencoded({ limit: "500kb", extended: true }));

// Lightweight O(1)-memory rolling runtime metrics for observability
const LATENCY_RING_SIZE = 500;
const latencyRing = new Float64Array(LATENCY_RING_SIZE);
let latencyIdx = 0;
let latencyCount = 0;
let activeRequests = 0;
let totalRequests = 0;
let serverErrorCount = 0;
let timeoutErrorCount = 0;

app.use((req, res, next) => {
  if (req.path === "/api/health") return next();
  activeRequests++;
  totalRequests++;
  const start = process.hrtime.bigint();
  let counted = false;
  const finish = () => {
    if (counted) return;
    counted = true;
    activeRequests = Math.max(0, activeRequests - 1);
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    latencyRing[latencyIdx] = ms;
    latencyIdx = (latencyIdx + 1) % LATENCY_RING_SIZE;
    if (latencyCount < LATENCY_RING_SIZE) latencyCount++;
    if (res.statusCode >= 500) serverErrorCount++;
    if (res.statusCode === 408 || res.statusCode === 504) timeoutErrorCount++;
  };
  res.on("finish", finish);
  res.on("close", finish);
  next();
});

const computeLatencyPercentiles = () => {
  if (latencyCount === 0) return { p50Ms: 0, p95Ms: 0, p99Ms: 0 };
  const sample = Array.from(latencyRing.subarray(0, latencyCount)).sort((a, b) => a - b);
  const pick = (p) => Math.round(sample[Math.min(sample.length - 1, Math.floor(p * (sample.length - 1)))] * 100) / 100;
  return { p50Ms: pick(0.5), p95Ms: pick(0.95), p99Ms: pick(0.99) };
};

// Health check with memory observability, DB pool state, and execution status
app.get("/api/health", (req, res) => {
  const mem = process.memoryUsage();
  const cpu = process.cpuUsage();
  res.json({
    status: "ok",
    message: "Exam platform API is running",
    uptimeSeconds: Math.round(process.uptime()),
    memoryMB: {
      rss: Math.round(mem.rss / 1024 / 1024),
      heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
      heapTotal: Math.round(mem.heapTotal / 1024 / 1024),
      external: Math.round(mem.external / 1024 / 1024),
    },
    cpuMs: {
      user: Math.round(cpu.user / 1000),
      system: Math.round(cpu.system / 1000),
    },
    requests: {
      active: activeRequests,
      total: totalRequests,
      serverErrors: serverErrorCount,
      timeouts: timeoutErrorCount,
      ...computeLatencyPercentiles(),
    },
    db: {
      readyState: mongoose.connection.readyState,
    },
    execution: getExecutionStatus(),
  });
});

app.use("/api/auth", authRoutes);
app.use("/api/exams", examRoutes);
app.use("/api/attempts", attemptRoutes);
app.use("/api/public", publicRoutes);

// Generic error-handling middleware to prevent process crashes
app.use((err, req, res, next) => {
  console.error("Unhandled error:", err.message);
  if (err.type === "entity.too.large") {
    return res.status(413).json({ message: "Payload too large. Please shorten your input." });
  }
  res.status(err.status || 500).json({ message: err.message || "Internal server error" });
});

const PORT = parseInt(process.env.PORT, 10) || 5000;
const HOST = "0.0.0.0";

let server;

connectDB().then(() => {
  server = app.listen(PORT, HOST, () => {
    const mem = process.memoryUsage();
    console.log(`🚀 Server running on http://${HOST}:${PORT}`);
    console.log(`📊 Memory baseline: RSS ${Math.round(mem.rss / 1024 / 1024)}MB | Heap ${Math.round(mem.heapUsed / 1024 / 1024)}MB`);
  });
  // Align Node HTTP keep-alive with Render's reverse proxy (>60s) to prevent 502 connection reset races
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.requestTimeout = 35000;
}).catch((err) => {
  console.error("Failed to start server due to database connection error:", err.message);
  process.exit(1);
});

// Graceful shutdown handling for Render deployments and container recycling
const gracefulShutdown = async (signal) => {
  console.log(`\n🛑 Received ${signal}. Starting graceful shutdown...`);
  if (server) {
    server.close(() => {
      console.log("HTTP server closed.");
    });
  }
  await disconnectDB();
  console.log("Graceful shutdown completed successfully. Exiting.");
  process.exit(0);
};

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled Rejection:", reason);
});

process.on("uncaughtException", (error) => {
  console.error("Uncaught Exception:", error);
});
