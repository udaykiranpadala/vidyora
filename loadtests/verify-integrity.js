import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import Attempt from "../backend/src/models/Attempt.js";
import { getTestMongoUri } from "./seed-test-data.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.resolve(__dirname, "../backend/package.json"));
const dotenv = require("dotenv");
const mongoose = require("mongoose");

dotenv.config({ path: path.resolve(__dirname, "../backend/.env") });

export async function verifyIntegrity(examId, expectedStudentCount, expectedMcqCount, expectedScorePerStudent = null) {
  const uri = getTestMongoUri();
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });

  const attempts = await Attempt.find({ exam: examId }).lean();

  const rollCounts = new Map();
  let duplicateAttempts = 0;
  let incompleteAttempts = 0;
  let duplicateQuestionAnswers = 0;
  let missingMcqAnswers = 0;
  let scoreMismatches = 0;
  let pendingGrading = 0;

  for (const att of attempts) {
    const roll = att.candidateRollNumber || att.candidateName;
    rollCounts.set(roll, (rollCounts.get(roll) || 0) + 1);
    if (rollCounts.get(roll) > 1) duplicateAttempts++;

    if (att.status !== "completed") incompleteAttempts++;

    const seenQ = new Set();
    let computedScore = 0;
    let mcqCount = 0;
    for (const ans of att.answers || []) {
      const qStr = ans.question?.toString();
      if (seenQ.has(qStr)) duplicateQuestionAnswers++;
      seenQ.add(qStr);
      computedScore += ans.pointsEarned || 0;
      if (ans.type === "mcq") mcqCount++;
      if (ans.gradingStatus === "pending") pendingGrading++;
    }

    if (mcqCount < expectedMcqCount) missingMcqAnswers++;
    if (att.totalScore !== computedScore) scoreMismatches++;
    if (expectedScorePerStudent !== null && att.totalScore !== expectedScorePerStudent) {
      scoreMismatches++;
    }
  }

  await mongoose.disconnect();

  return {
    totalAttemptsFound: attempts.length,
    expectedStudentCount,
    uniqueStudents: rollCounts.size,
    duplicateAttempts,
    incompleteAttempts,
    duplicateQuestionAnswers,
    missingMcqAnswers,
    scoreMismatches,
    pendingGrading,
    passed:
      attempts.length === expectedStudentCount &&
      rollCounts.size === expectedStudentCount &&
      duplicateAttempts === 0 &&
      incompleteAttempts === 0 &&
      duplicateQuestionAnswers === 0 &&
      missingMcqAnswers === 0 &&
      scoreMismatches === 0,
  };
}
