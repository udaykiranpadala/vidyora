import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.resolve(__dirname, "../backend/package.json"));

const dotenv = require("dotenv");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

dotenv.config({ path: path.resolve(__dirname, "../backend/.env") });

import Organizer from "../backend/src/models/Organizer.js";
import Exam from "../backend/src/models/Exam.js";
import Question from "../backend/src/models/Question.js";
import Attempt from "../backend/src/models/Attempt.js";

const TEST_DB_NAME = process.env.LOADTEST_DB_NAME || "vidyora_loadtest";

if (TEST_DB_NAME === "examplatform") {
  throw new Error("SAFETY ABORT: Refusing to seed or clear production database 'examplatform'!");
}

export function getTestMongoUri() {
  const raw = process.env.LOADTEST_MONGO_URI || process.env.MONGO_URI;
  if (!raw) throw new Error("MONGO_URI is not configured");
  const u = new URL(raw);
  u.pathname = `/${TEST_DB_NAME}`;
  return u.toString();
}

export async function seedLoadTestData() {
  const uri = getTestMongoUri();
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });

  if (mongoose.connection.name === "examplatform") {
    throw new Error("SAFETY ABORT: Connected to production database!");
  }

  // Clean ONLY isolated test database collections
  await Promise.all([
    Organizer.deleteMany({}),
    Exam.deleteMany({}),
    Question.deleteMany({}),
    Attempt.deleteMany({}),
  ]);

  const passwordHash = await bcrypt.hash("LoadTest@123", 10);
  const organizer = await Organizer.create({
    email: "loadtest-organizer@vidyora.test",
    username: "loadtest_org",
    passwordHash,
    isEmailVerified: true,
    collegeName: "Vidyora LoadTest University",
  });

  const token = jwt.sign({ organizerId: organizer._id }, process.env.JWT_SECRET, {
    expiresIn: "24h",
  });

  const exam = await Exam.create({
    organizer: organizer._id,
    title: "Vidyora Concurrency Benchmark Exam",
    description: "Isolated load-test exam with MCQs and Coding challenges",
    accessCode: "LOAD99",
    isPublished: true,
    isClosed: false,
    isLeaderboardPublished: true,
    settings: {
      duration: 60,
      enableFullScreen: true,
      warningLimit: 5,
      autoSubmit: true,
      allowRunCode: true,
      partialScoring: true,
    },
  });

  const questions = [];
  // 5 MCQ questions (10 points each -> max 50 MCQ pts)
  for (let i = 0; i < 5; i++) {
    const q = await Question.create({
      exam: exam._id,
      type: "mcq",
      title: `MCQ ${i + 1}: Concurrency & Systems`,
      statement: `Select the correct answer for load test MCQ #${i + 1}.`,
      timerSeconds: 120,
      options: [
        { text: "Option A (Correct)", isCorrect: true },
        { text: "Option B", isCorrect: false },
        { text: "Option C", isCorrect: false },
        { text: "Option D", isCorrect: false },
      ],
      totalPoints: 10,
      order: i,
    });
    questions.push(q);
  }

  // 2 Coding questions (25 points each -> max 50 Coding pts, total max 100 pts)
  for (let j = 0; j < 2; j++) {
    const q = await Question.create({
      exam: exam._id,
      type: "coding",
      title: `Coding ${j + 1}: Echo / Sum`,
      statement: `Write a program that prints the expected output for problem #${j + 1}.`,
      timerSeconds: 600,
      allowedLanguages: ["python", "cpp", "javascript"],
      starterCode: { python: "print(input())" },
      testCases: [
        { input: "10", expectedOutput: "10", points: 10, isHidden: false },
        { input: "42", expectedOutput: "42", points: 15, isHidden: true },
      ],
      totalPoints: 25,
      order: 5 + j,
    });
    questions.push(q);
  }

  exam.questions = questions.map((q) => q._id);
  await exam.save();

  const summary = {
    dbName: mongoose.connection.name,
    organizerId: organizer._id.toString(),
    organizerToken: token,
    examId: exam._id.toString(),
    accessCode: exam.accessCode,
    mcqIds: questions.filter((q) => q.type === "mcq").map((q) => q._id.toString()),
    codingIds: questions.filter((q) => q.type === "coding").map((q) => q._id.toString()),
  };

  await mongoose.disconnect();
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  seedLoadTestData()
    .then((res) => {
      console.log("Seeded isolated load-test database:", JSON.stringify(res, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error("Seed failed:", err);
      process.exit(1);
    });
}
