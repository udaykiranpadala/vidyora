import mongoose from "mongoose";
import Exam from "../models/Exam.js";
import Question from "../models/Question.js";
import Attempt from "../models/Attempt.js";
import { runAgainstTestCases, getExecutionStatus } from "../utils/judge0.js";

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

// Bounded background retry queue for coding answers that hit Judge0 capacity during a 100+ submit spike
const MAX_PENDING_GRADING_TASKS = 200;
const pendingGradingQueue = [];
let gradingWorkerActive = false;

const recomputeAttemptTotals = async (attemptId) => {
  await Attempt.updateOne(
    { _id: attemptId },
    [
      {
        $set: {
          totalScore: { $sum: "$answers.pointsEarned" },
          totalTimeSeconds: { $sum: "$answers.timeTakenSeconds" },
        },
      },
    ]
  );
};

const processPendingGradingQueue = async () => {
  if (gradingWorkerActive) return;
  gradingWorkerActive = true;
  try {
    while (pendingGradingQueue.length > 0) {
      const task = pendingGradingQueue.shift();
      try {
        const { results, totalPointsEarned } = await runAgainstTestCases(
          task.code,
          task.language,
          task.testCases,
          { fileName: task.fileName }
        );
        const mappedResults = results.map((r) => ({
          passed: r.passed,
          pointsEarned: r.pointsEarned,
        }));
        await Attempt.updateOne(
          { _id: task.attemptId, "answers.question": task.questionId },
          {
            $set: {
              "answers.$.testCaseResults": mappedResults,
              "answers.$.pointsEarned": totalPointsEarned,
              "answers.$.gradingStatus": "graded",
            },
          }
        );
        await recomputeAttemptTotals(task.attemptId);
      } catch (err) {
        if (task.retries < 3) {
          task.retries += 1;
          await new Promise((r) => setTimeout(r, 1500 * task.retries));
          pendingGradingQueue.push(task);
        } else {
          console.warn(
            `[BackgroundGrader] Exhausted retries for attempt=${task.attemptId} question=${task.questionId}: ${err.message}`
          );
          await Attempt.updateOne(
            { _id: task.attemptId, "answers.question": task.questionId },
            { $set: { "answers.$.gradingStatus": "failed" } }
          ).catch(() => {});
        }
      }
    }
  } finally {
    gradingWorkerActive = false;
  }
};

const enqueueDeferredGrading = (task) => {
  if (pendingGradingQueue.length >= MAX_PENDING_GRADING_TASKS) {
    return false;
  }
  pendingGradingQueue.push({ ...task, retries: 0 });
  setImmediate(processPendingGradingQueue);
  return true;
};

// STEP 1: Candidate enters access code + name -> starts (or resumes) an attempt
export const joinExam = async (req, res) => {
  try {
    const { accessCode } = req.params;
    const {
      candidateName,
      candidateRollNumber,
      password,
      candidateYear,
      candidateSection,
      candidateBranch,
    } = req.body;

    if (!candidateName || !candidateName.trim()) {
      return res.status(400).json({ message: "Name is required" });
    }
    if (!candidateYear) {
      return res.status(400).json({ message: "Year is required" });
    }
    if (!candidateSection || !candidateSection.trim()) {
      return res.status(400).json({ message: "Section is required" });
    }
    if (!candidateBranch || !candidateBranch.trim()) {
      return res.status(400).json({ message: "Branch is required" });
    }

    const exam = await Exam.findOne({ accessCode: accessCode.toUpperCase() })
      .select("_id title isPublished isClosed startAt endAt settings")
      .lean();

    if (!exam) {
      return res.status(404).json({ message: "Invalid exam code" });
    }
    if (!exam.isPublished) {
      return res.status(403).json({ message: "This exam has not been published yet" });
    }
    if (exam.isClosed || (exam.endAt && new Date() > new Date(exam.endAt))) {
      return res.status(403).json({ message: "This exam has closed" });
    }

    // Verify Password if required by the organizer
    const settings = exam.settings || {};
    if (settings.password && settings.password.trim() !== "") {
      if (!password || password.trim() !== settings.password.trim()) {
        return res.status(401).json({
          message: "Incorrect exam password. Please request it from the organizer.",
        });
      }
    }

    // Verify Student Roster if restricted
    if (settings.roster && Array.isArray(settings.roster) && settings.roster.length > 0) {
      const isAllowed = settings.roster.some(
        (item) =>
          (candidateRollNumber &&
            candidateRollNumber.trim().toLowerCase() === item.toLowerCase()) ||
          (candidateName && candidateName.trim().toLowerCase() === item.toLowerCase())
      );
      if (!isAllowed) {
        return res.status(403).json({
          message:
            "Access Restricted: Your name or roll number is not listed in the enrolled student roster.",
        });
      }
    }

    const cleanRoll = candidateRollNumber ? candidateRollNumber.trim().toUpperCase() : "";
    const cleanName = candidateName.trim().toUpperCase();
    const attemptKey = `${exam._id}:${cleanRoll ? `ROLL:${cleanRoll}` : `NAME:${cleanName}`}`;

    // Run question metadata fetch and indexed attempt lookup in parallel (saves 1 full DB RTT)
    const exactFilter = cleanRoll
      ? { exam: exam._id, $or: [{ attemptKey }, { candidateRollNumber: cleanRoll }] }
      : { exam: exam._id, $or: [{ attemptKey }, { candidateName: cleanName }] };

    const [questions, matches] = await Promise.all([
      Question.find({ exam: exam._id })
        .sort({ order: 1 })
        .select("_id type timerSeconds order")
        .lean(),
      Attempt.find(exactFilter).select("_id status startedAt").lean(),
    ]);

    if (questions.length === 0) {
      return res.status(400).json({ message: "This exam has no questions yet" });
    }

    let attempt = matches.find((m) => m.status === "in_progress") || null;

    if (!attempt) {
      const completedAttempt = matches.find((m) => m.status === "completed");
      if (completedAttempt) {
        return res.status(403).json({
          message:
            "You have already completed this exam. If you need a re-attempt, please contact your organizer to reset your result.",
        });
      }

      const remainingTimes = {};
      questions.forEach((q) => {
        remainingTimes[q._id.toString()] = q.timerSeconds;
      });

      const shuffleArray = (array) => {
        const arr = [...array];
        for (let i = arr.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [arr[i], arr[j]] = [arr[j], arr[i]];
        }
        return arr;
      };

      const { shuffleMcqs, shuffleCoding, shuffleAllQuestions } = settings;
      let orderedQuestions = [...questions];

      if (shuffleAllQuestions || (shuffleMcqs && shuffleCoding)) {
        orderedQuestions = shuffleArray(orderedQuestions);
      } else if (shuffleMcqs) {
        const mcqQs = shuffleArray(orderedQuestions.filter((q) => q.type === "mcq"));
        let mcqIdx = 0;
        orderedQuestions = orderedQuestions.map((q) =>
          q.type === "mcq" ? mcqQs[mcqIdx++] : q
        );
      } else if (shuffleCoding) {
        const codingQs = shuffleArray(orderedQuestions.filter((q) => q.type === "coding"));
        let codingIdx = 0;
        orderedQuestions = orderedQuestions.map((q) =>
          q.type === "coding" ? codingQs[codingIdx++] : q
        );
      }

      const questionOrderIds = orderedQuestions.map((q) => q._id);

      try {
        attempt = await Attempt.create({
          exam: exam._id,
          candidateName: cleanName,
          candidateRollNumber: cleanRoll,
          candidateYear,
          candidateSection: candidateSection.trim(),
          candidateBranch: candidateBranch.trim(),
          attemptKey,
          questionRemainingTimes: remainingTimes,
          questionOrder: questionOrderIds,
        });
      } catch (createErr) {
        // Atomic race protection: if concurrent request created same attemptKey first
        if (createErr.code === 11000) {
          const existing = await Attempt.findOne({ attemptKey })
            .select("_id status startedAt")
            .lean();
          if (existing?.status === "completed") {
            return res.status(403).json({
              message:
                "You have already completed this exam. If you need a re-attempt, please contact your organizer to reset your result.",
            });
          }
          if (existing) {
            attempt = existing;
          } else {
            throw createErr;
          }
        } else {
          throw createErr;
        }
      }
    }

    res.status(201).json({
      attemptId: attempt._id,
      examTitle: exam.title,
      totalQuestions: questions.length,
      settings: exam.settings || {},
      startedAt: attempt.startedAt,
      startAt: exam.startAt,
      endAt: exam.endAt,
    });
  } catch (err) {
    console.error("joinExam error:", err.message);
    res.status(500).json({ message: "Failed to join exam" });
  }
};

// Helper - shapes a question for the test-taker, hiding answer-revealing fields
const sanitizeQuestionForCandidate = (question, shuffleOptions = false, attemptId = null) => {
  const base = {
    _id: question._id,
    type: question.type,
    title: question.title,
    statement: question.statement,
    timerSeconds: question.timerSeconds,
    totalPoints: question.totalPoints,
  };

  if (question.type === "mcq") {
    let optionsToExpose = (question.options || []).map((o, idx) => ({
      text: o.text,
      originalIndex: idx,
    }));

    if (shuffleOptions && attemptId && optionsToExpose.length > 1) {
      const seedStr = attemptId.toString() + question._id.toString();
      let seedNum = 0;
      for (let i = 0; i < seedStr.length; i++) {
        seedNum = (seedNum << 5) - seedNum + seedStr.charCodeAt(i);
        seedNum |= 0;
      }
      let currentSeed = Math.abs(seedNum) || 1;
      const pseudoRandom = () => {
        const x = Math.sin(currentSeed++) * 10000;
        return x - Math.floor(x);
      };
      for (let i = optionsToExpose.length - 1; i > 0; i--) {
        const j = Math.floor(pseudoRandom() * (i + 1));
        [optionsToExpose[i], optionsToExpose[j]] = [optionsToExpose[j], optionsToExpose[i]];
      }
    }

    return {
      ...base,
      options: optionsToExpose,
    };
  }

  const langs =
    question.allowedLanguages && question.allowedLanguages.length > 0
      ? question.allowedLanguages
      : ["python", "cpp", "c", "java", "javascript"];

  const sampleCases = (question.testCases || []).filter((tc) => !tc.isHidden);
  const sampleTestCasesToExpose =
    sampleCases.length > 0
      ? sampleCases
      : question.testCases?.length > 0
      ? [question.testCases[0]]
      : [];

  return {
    ...base,
    allowedLanguages: langs,
    starterCode: question.starterCode || {},
    sampleTestCases: sampleTestCasesToExpose.map((tc) => ({
      input: tc.input || "",
      expectedOutput: tc.expectedOutput || "",
      points: tc.points || 0,
    })),
  };
};

// Get the question at a given index (0-based) for this attempt
export const getQuestionForAttempt = async (req, res) => {
  try {
    const { attemptId, index } = req.params;
    if (!isValidObjectId(attemptId)) {
      return res.status(404).json({ message: "Attempt not found" });
    }

    const attempt = await Attempt.findById(attemptId)
      .select(
        "_id exam status startedAt questionOrder questionRemainingTimes answers.question answers.type answers.selectedOptionIndex answers.language answers.fileName answers.code answers.pointsEarned tabSwitchCount fullscreenExitCount pasteAttemptCount candidateName candidateRollNumber candidateYear candidateBranch candidateSection"
      )
      .lean();

    if (!attempt) {
      return res.status(404).json({ message: "Attempt not found" });
    }
    if (attempt.status === "completed") {
      return res.status(403).json({ message: "This exam attempt is already complete" });
    }

    const idx = parseInt(index, 10);
    if (Number.isNaN(idx) || idx < 0) {
      return res.status(404).json({ message: "Question not found" });
    }

    const hintedQuestionId =
      attempt.questionOrder && attempt.questionOrder.length > idx
        ? attempt.questionOrder[idx]
        : null;

    // Fetch exam, lightweight question list, AND target question in parallel (2 DB RTTs instead of 3)
    const [exam, questionMetaList, hintedQuestion] = await Promise.all([
      Exam.findById(attempt.exam)
        .select("settings startAt endAt isClosed")
        .lean(),
      Question.find({ exam: attempt.exam })
        .sort({ order: 1 })
        .select("_id type title order totalPoints timerSeconds")
        .lean(),
      hintedQuestionId
        ? Question.findById(hintedQuestionId)
            .select("_id type title statement timerSeconds totalPoints options allowedLanguages starterCode testCases")
            .lean()
        : Promise.resolve(null),
    ]);

    if (exam && (exam.isClosed || (exam.endAt && new Date() > new Date(exam.endAt)))) {
      await Attempt.updateOne(
        { _id: attemptId, status: "in_progress" },
        { $set: { status: "completed", completedAt: new Date() } }
      );
      return res.status(403).json({ message: "This exam has ended" });
    }

    if (exam && exam.startAt && new Date() < new Date(exam.startAt)) {
      return res.status(403).json({ message: "This exam has not started yet" });
    }

    // Order lightweight metadata list according to candidate's questionOrder
    let orderedMeta = questionMetaList;
    if (attempt.questionOrder && attempt.questionOrder.length > 0) {
      const orderMap = new Map();
      attempt.questionOrder.forEach((id, i) => {
        orderMap.set(id.toString(), i);
      });
      orderedMeta = [...questionMetaList].sort((a, b) => {
        const posA = orderMap.has(a._id.toString()) ? orderMap.get(a._id.toString()) : 9999;
        const posB = orderMap.has(b._id.toString()) ? orderMap.get(b._id.toString()) : 9999;
        return posA - posB;
      });
    }

    const totalQuestionsCount = orderedMeta.length;
    const targetMeta = orderedMeta[idx];
    if (!targetMeta) {
      return res.status(404).json({ message: "Question not found" });
    }

    const currentQuestion =
      hintedQuestion && hintedQuestion._id.toString() === targetMeta._id.toString()
        ? hintedQuestion
        : await Question.findById(targetMeta._id)
            .select("_id type title statement timerSeconds totalPoints options allowedLanguages starterCode testCases")
            .lean();

    if (!currentQuestion) {
      return res.status(404).json({ message: "Question not found" });
    }

    const allQuestions = orderedMeta.map((q) => ({
      _id: q._id,
      type: q.type,
      title: q.title,
      order: q.order,
      totalPoints: q.totalPoints,
      timerSeconds: q.timerSeconds,
    }));

    const qrt =
      attempt.questionRemainingTimes instanceof Map
        ? Object.fromEntries(attempt.questionRemainingTimes)
        : attempt.questionRemainingTimes || {};

    res.json({
      question: sanitizeQuestionForCandidate(
        currentQuestion,
        exam?.settings?.shuffleOptions,
        attempt._id
      ),
      questionIndex: idx,
      totalQuestions: totalQuestionsCount,
      settings: exam?.settings || {},
      startedAt: attempt.startedAt,
      endAt: exam?.endAt,
      questionList: allQuestions,
      questionRemainingTimes: qrt,
      answers: (attempt.answers || []).map((a) => ({
        question: a.question,
        type: a.type,
        selectedOptionIndex: a.selectedOptionIndex,
        language: a.language,
        fileName: a.fileName || getVirtualFileName(a.language),
        code: a.code,
        pointsEarned: a.pointsEarned,
      })),
      tabSwitchCount: attempt.tabSwitchCount || 0,
      fullscreenExitCount: attempt.fullscreenExitCount || 0,
      pasteAttemptCount: attempt.pasteAttemptCount || 0,
      candidateName: attempt.candidateName,
      candidateRollNumber: attempt.candidateRollNumber,
      candidateYear: attempt.candidateYear,
      candidateBranch: attempt.candidateBranch,
      candidateSection: attempt.candidateSection,
    });
  } catch (err) {
    console.error("getQuestionForAttempt error:", err.message);
    res.status(500).json({ message: "Failed to load question" });
  }
};

const normalizeLangName = (lang) => {
  const l = (lang || "").toLowerCase().trim();
  if (l === "c++" || l === "cpp17" || l === "cpp20") return "cpp";
  if (l === "py" || l === "python3") return "python";
  if (l === "js" || l === "node") return "javascript";
  return l;
};

const VIRTUAL_FILE_NAMES = {
  java: "solution.java",
  c: "solution.c",
  cpp: "solution.cpp",
  python: "solution.py",
};

const getVirtualFileName = (lang) => VIRTUAL_FILE_NAMES[normalizeLangName(lang)] || null;

// Run code against SAMPLE test cases only (instant feedback, not graded)
export const runCode = async (req, res) => {
  try {
    const { attemptId } = req.params;
    const { questionId, code, language, fileName, customInput } = req.body;

    if (!isValidObjectId(attemptId) || !isValidObjectId(questionId)) {
      return res.status(404).json({ message: "Attempt or question not found" });
    }

    const [attempt, question] = await Promise.all([
      Attempt.findById(attemptId).select("status exam").lean(),
      Question.findById(questionId).select("exam type allowedLanguages testCases").lean(),
    ]);

    if (!attempt || attempt.status === "completed") {
      return res.status(403).json({ message: "Attempt not available" });
    }
    if (
      !question ||
      question.type !== "coding" ||
      question.exam.toString() !== attempt.exam.toString()
    ) {
      return res.status(404).json({ message: "Coding question not found" });
    }

    const availableLangs =
      question.allowedLanguages && question.allowedLanguages.length > 0
        ? question.allowedLanguages
        : ["python", "cpp", "c", "java", "javascript"];

    const selectedLang = language || availableLangs[0] || "python";
    const allowed = availableLangs.map(normalizeLangName);
    const targetLang = normalizeLangName(selectedLang);

    const activeLanguage =
      allowed.length === 0 || allowed.includes(targetLang) || allowed.includes("all")
        ? selectedLang
        : availableLangs[0];

    let testCasesToRun;
    if (customInput !== undefined && customInput !== null) {
      testCasesToRun = [
        {
          input: customInput,
          expectedOutput: "",
          points: 0,
          isHidden: false,
        },
      ];
    } else {
      testCasesToRun = (question.testCases || []).filter((tc) => !tc.isHidden);
      if (testCasesToRun.length === 0 && question.testCases && question.testCases.length > 0) {
        testCasesToRun = [question.testCases[0]];
      }
    }

    if (testCasesToRun.length === 0) {
      return res.json({ results: [], message: "No test cases configured for this question." });
    }

    // Pre-flight check: return early if code is blank without calling compiler engine
    if (!code || !code.trim()) {
      return res.json({
        results: testCasesToRun.map((tc) => ({
          passed: false,
          pointsEarned: 0,
          stdout: "",
          stderr: "No code provided to execute.",
          compileOutput: "No code provided to execute.",
          status: { id: 11, description: "Runtime Error (No Code)" },
          time: 0,
          memory: 0,
          exit_code: 1,
          input: tc.input || "",
          expectedOutput: tc.expectedOutput || "",
        })),
        compileError: "Please write some code before running.",
      });
    }

    const effectiveFileName = getVirtualFileName(activeLanguage) || fileName || null;

    let results;
    let compileError = null;
    try {
      const runRes = await runAgainstTestCases(code, activeLanguage, testCasesToRun, {
        fileName: effectiveFileName,
      });
      results = runRes.results;
      compileError = runRes.compileError;
    } catch (err) {
      if (
        err.status === 429 ||
        err.code === "ERR_CONCURRENCY_LIMIT" ||
        err.code === "ERR_UPSTREAM_RATE_LIMIT"
      ) {
        return res.status(429).json({
          message:
            err.message ||
            "Server is currently busy grading other submissions. Please retry in a few seconds.",
        });
      }
      console.warn("Judge0 execution warning:", err.message);
      return res.status(400).json({
        message: err.message || "Code execution failed.",
      });
    }

    res.json({ results, compileError });
  } catch (err) {
    console.error("runCode error:", err.message);
    res.status(500).json({ message: "Failed to run code. Check your execution parameters." });
  }
};

// Submit final or draft answer for a question using atomic MongoDB array updates (race-free)
export const submitAnswer = async (req, res) => {
  try {
    const { attemptId } = req.params;
    const {
      questionId,
      type,
      selectedOptionIndex,
      code,
      language,
      fileName,
      timeTakenSeconds,
      autoSubmitted,
      remainingSeconds,
      isDraft,
    } = req.body;

    if (!isValidObjectId(attemptId) || !isValidObjectId(questionId)) {
      return res.status(404).json({ message: "Attempt or question not found" });
    }

    const questionSelect = isDraft
      ? "_id exam type"
      : "_id exam type options totalPoints testCases";

    const [attempt, question] = await Promise.all([
      Attempt.findById(attemptId).select("_id exam status").lean(),
      Question.findById(questionId).select(questionSelect).lean(),
    ]);

    if (!attempt || attempt.status === "completed") {
      return res.status(403).json({ message: "Attempt not available" });
    }
    if (!question || question.exam.toString() !== attempt.exam.toString()) {
      return res.status(404).json({ message: "Question not found" });
    }

    const exam = await Exam.findById(attempt.exam).select("endAt isClosed").lean();
    if (exam && (exam.isClosed || (exam.endAt && new Date() > new Date(exam.endAt)))) {
      await Attempt.updateOne(
        { _id: attemptId, status: "in_progress" },
        { $set: { status: "completed", completedAt: new Date() } }
      );
      return res.status(403).json({ message: "Attempt not available (Exam has ended)" });
    }

    const normalizedTime = Number.isFinite(Number(timeTakenSeconds))
      ? Math.max(0, Number(timeTakenSeconds))
      : 0;
    const effectiveType = type || question.type;
    const effectiveFileName =
      effectiveType === "coding" ? getVirtualFileName(language) || fileName || null : null;

    let pointsEarned = 0;
    let testCaseResults = [];
    let gradingStatus = "none";
    let shouldUpdateGrading = false;

    if (effectiveType === "mcq") {
      if (!isDraft) {
        const isCorrect =
          selectedOptionIndex !== null &&
          selectedOptionIndex !== undefined &&
          question.options?.[selectedOptionIndex]?.isCorrect === true;
        pointsEarned = isCorrect ? question.totalPoints || 0 : 0;
        gradingStatus = "graded";
        shouldUpdateGrading = true;
      } else if (question.options) {
        const isCorrect =
          selectedOptionIndex !== null &&
          selectedOptionIndex !== undefined &&
          question.options?.[selectedOptionIndex]?.isCorrect === true;
        pointsEarned = isCorrect ? question.totalPoints || 0 : 0;
        gradingStatus = "graded";
        shouldUpdateGrading = true;
      }
    } else {
      if (isDraft) {
        // Draft save: never run Judge0 and never clobber previously graded testCaseResults
        shouldUpdateGrading = false;
      } else if (code && code.trim() && language) {
        try {
          const { results, totalPointsEarned } = await runAgainstTestCases(
            code,
            language,
            question.testCases || [],
            { fileName: effectiveFileName }
          );
          testCaseResults = results.map((r) => ({
            passed: r.passed,
            pointsEarned: r.pointsEarned,
          }));
          pointsEarned = totalPointsEarned;
          gradingStatus = "graded";
          shouldUpdateGrading = true;
        } catch (err) {
          console.warn(
            "Judge0 grading service busy/offline during submitAnswer; saving code with pending status:",
            err.message
          );
          // Mark pending instead of writing fake 0-point testCaseResults so completeAttempt grades it
          gradingStatus = "pending";
          shouldUpdateGrading = false;
        }
      } else {
        testCaseResults = (question.testCases || []).map(() => ({
          passed: false,
          pointsEarned: 0,
        }));
        pointsEarned = 0;
        gradingStatus = "graded";
        shouldUpdateGrading = true;
      }
    }

    const newAnswerRecord = {
      question: question._id,
      type: effectiveType,
      selectedOptionIndex: effectiveType === "mcq" ? selectedOptionIndex ?? null : null,
      language: effectiveType === "coding" ? language || null : null,
      fileName: effectiveFileName,
      code: effectiveType === "coding" ? code || "" : "",
      testCaseResults: shouldUpdateGrading && effectiveType === "coding" ? testCaseResults : [],
      pointsEarned: shouldUpdateGrading ? pointsEarned : 0,
      gradingStatus: shouldUpdateGrading
        ? gradingStatus
        : gradingStatus === "pending"
        ? "pending"
        : "none",
      autoSubmitted: !!autoSubmitted,
      timeTakenSeconds: normalizedTime,
    };

    // Single atomic aggregation-pipeline update: upserts the answer element, preserves prior
    // coding grading during draft saves, updates remainingSeconds, and recomputes totalScore/totalTimeSeconds
    const mergedExistingExpr = {
      $mergeObjects: [
        "$$ans",
        {
          type: effectiveType,
          autoSubmitted: !!autoSubmitted,
          timeTakenSeconds: normalizedTime,
          ...(effectiveType === "mcq"
            ? { selectedOptionIndex: selectedOptionIndex ?? null }
            : { language: language || null, fileName: effectiveFileName, code: code || "" }),
          ...(shouldUpdateGrading
            ? {
                pointsEarned,
                gradingStatus,
                ...(effectiveType === "coding" ? { testCaseResults } : {}),
              }
            : gradingStatus === "pending"
            ? { gradingStatus: "pending" }
            : {}),
        },
      ],
    };

    const stage1Set = {
      answers: {
        $cond: [
          { $in: [question._id, { $ifNull: ["$answers.question", []] }] },
          {
            $map: {
              input: "$answers",
              as: "ans",
              in: {
                $cond: [
                  { $eq: ["$$ans.question", question._id] },
                  mergedExistingExpr,
                  "$$ans",
                ],
              },
            },
          },
          { $concatArrays: [{ $ifNull: ["$answers", []] }, [newAnswerRecord]] },
        ],
      },
    };

    if (remainingSeconds !== undefined && remainingSeconds !== null) {
      stage1Set[`questionRemainingTimes.${question._id.toString()}`] = Number(remainingSeconds);
    }

    const updatedDoc = await Attempt.findOneAndUpdate(
      { _id: attemptId, status: "in_progress" },
      [
        { $set: stage1Set },
        {
          $set: {
            totalScore: { $sum: "$answers.pointsEarned" },
            totalTimeSeconds: { $sum: "$answers.timeTakenSeconds" },
          },
        },
      ],
      {
        new: true,
        projection: "totalScore answers.question answers.pointsEarned",
      }
    ).lean();

    if (!updatedDoc) {
      return res.status(403).json({ message: "Attempt not available" });
    }

    const savedAns = (updatedDoc.answers || []).find(
      (a) => a.question?.toString() === question._id.toString()
    );

    res.json({
      message: "Answer recorded successfully",
      pointsEarned: savedAns?.pointsEarned ?? pointsEarned,
      totalScore: updatedDoc.totalScore ?? 0,
    });
  } catch (err) {
    console.error("submitAnswer error:", err.message);
    res.status(500).json({ message: "Failed to save question response." });
  }
};

// Mark the whole attempt as completed atomically & idempotently
export const completeAttempt = async (req, res) => {
  try {
    const { attemptId } = req.params;
    if (!isValidObjectId(attemptId)) {
      return res.status(404).json({ message: "Attempt not found" });
    }

    // Atomic state transition prevents duplicate submissions / duplicate Judge0 grading
    const lockedAttempt = await Attempt.findOneAndUpdate(
      { _id: attemptId, status: "in_progress" },
      { $set: { status: "completed", completedAt: new Date() } },
      { new: true }
    ).lean();

    if (!lockedAttempt) {
      const exists = await Attempt.exists({ _id: attemptId });
      if (!exists) {
        return res.status(404).json({ message: "Attempt not found" });
      }
      return res.json({ message: "Exam submitted successfully", alreadyCompleted: true });
    }

    const answers = lockedAttempt.answers || [];
    const ungradedCoding = answers.filter(
      (ans) =>
        ans.type === "coding" &&
        ans.code &&
        ans.code.trim() &&
        ans.language &&
        (ans.gradingStatus === "pending" ||
          !ans.testCaseResults ||
          ans.testCaseResults.length === 0)
    );

    let gradingPending = false;

    if (ungradedCoding.length > 0) {
      const qIds = ungradedCoding.map((a) => a.question);
      const questions = await Question.find({ _id: { $in: qIds } })
        .select("_id testCases")
        .lean();
      const qMap = new Map(questions.map((q) => [q._id.toString(), q]));

      const execStatus = getExecutionStatus();
      const queueSaturated = execStatus.queued >= Math.floor(execStatus.maxQueue * 0.75);

      for (const ans of ungradedCoding) {
        const q = qMap.get(ans.question.toString());
        if (!q || !q.testCases || q.testCases.length === 0) continue;

        const ansFileName = ans.fileName || getVirtualFileName(ans.language);

        if (queueSaturated) {
          enqueueDeferredGrading({
            attemptId,
            questionId: ans.question,
            code: ans.code,
            language: ans.language,
            fileName: ansFileName,
            testCases: q.testCases,
          });
          gradingPending = true;
          continue;
        }

        try {
          const { results, totalPointsEarned } = await runAgainstTestCases(
            ans.code,
            ans.language,
            q.testCases,
            { fileName: ansFileName }
          );
          const mappedResults = results.map((r) => ({
            passed: r.passed,
            pointsEarned: r.pointsEarned,
          }));
          await Attempt.updateOne(
            { _id: attemptId, "answers.question": ans.question },
            {
              $set: {
                "answers.$.testCaseResults": mappedResults,
                "answers.$.pointsEarned": totalPointsEarned,
                "answers.$.gradingStatus": "graded",
              },
            }
          );
        } catch (err) {
          console.warn("Judge0 final evaluation deferred to background queue:", err.message);
          enqueueDeferredGrading({
            attemptId,
            questionId: ans.question,
            code: ans.code,
            language: ans.language,
            fileName: ansFileName,
            testCases: q.testCases,
          });
          gradingPending = true;
        }
      }
    }

    await recomputeAttemptTotals(attemptId);

    res.json({
      message: "Exam submitted successfully",
      ...(gradingPending ? { gradingPending: true } : {}),
    });
  } catch (err) {
    console.error("completeAttempt error:", err.message);
    res.status(500).json({ message: "Failed to complete attempt" });
  }
};

// Anti-cheat event logging (atomic $inc, zero VersionError under simultaneous events)
export const logCheatEvent = async (req, res) => {
  try {
    const { attemptId } = req.params;
    const { eventType } = req.body;

    if (!isValidObjectId(attemptId)) {
      return res.status(404).json({ message: "Attempt not found" });
    }

    const fieldMap = {
      tab_switch: "tabSwitchCount",
      fullscreen_exit: "fullscreenExitCount",
      paste_attempt: "pasteAttemptCount",
      copy_attempt: "pasteAttemptCount",
      cut_attempt: "pasteAttemptCount",
    };
    const field = fieldMap[eventType];
    if (!field) {
      return res.status(400).json({ message: "Unknown event type" });
    }

    const updated = await Attempt.findOneAndUpdate(
      { _id: attemptId, status: "in_progress" },
      { $inc: { [field]: 1 } },
      {
        new: true,
        projection: "exam tabSwitchCount fullscreenExitCount pasteAttemptCount",
      }
    ).lean();

    if (!updated) {
      return res.status(403).json({ message: "Attempt not available" });
    }

    const exam = await Exam.findById(updated.exam)
      .select("endAt isClosed settings.autoSubmit settings.warningLimit")
      .lean();

    if (exam && (exam.isClosed || (exam.endAt && new Date() > new Date(exam.endAt)))) {
      await Attempt.updateOne(
        { _id: attemptId, status: "in_progress" },
        { $set: { status: "completed", completedAt: new Date() } }
      );
      return res.status(403).json({ message: "Attempt not available (Exam has ended)" });
    }

    const totalWarnings =
      (updated.tabSwitchCount || 0) +
      (updated.fullscreenExitCount || 0) +
      (updated.pasteAttemptCount || 0);

    const settings = exam?.settings || {};
    let autoSubmitted = false;

    if (settings.autoSubmit && settings.warningLimit && totalWarnings >= settings.warningLimit) {
      await Attempt.updateOne(
        { _id: attemptId, status: "in_progress" },
        { $set: { status: "completed", completedAt: new Date() } }
      );
      autoSubmitted = true;
    }

    res.json({
      message: "Security violation logged",
      eventType,
      totalWarnings,
      warningLimit: settings.warningLimit,
      autoSubmitted,
    });
  } catch (err) {
    console.error("logCheatEvent error:", err.message);
    res.status(500).json({ message: "Failed to log event" });
  }
};

// GET /api/attempts/:attemptId/lobby - fetch exam lobby metadata without exposing actual question details
export const getAttemptLobby = async (req, res) => {
  try {
    const { attemptId } = req.params;
    if (!isValidObjectId(attemptId)) {
      return res.status(404).json({ message: "Attempt not found" });
    }

    const attempt = await Attempt.findById(attemptId)
      .select(
        "exam startedAt questionOrder candidateName candidateRollNumber candidateYear candidateBranch candidateSection"
      )
      .lean();

    if (!attempt) {
      return res.status(404).json({ message: "Attempt not found" });
    }

    const [exam, questions] = await Promise.all([
      Exam.findById(attempt.exam)
        .select("title accessCode isLeaderboardPublished isClosed startAt endAt settings")
        .lean(),
      Question.find({ exam: attempt.exam })
        .sort({ order: 1 })
        .select("_id order title totalPoints type")
        .lean(),
    ]);

    if (!exam) {
      return res.status(404).json({ message: "Exam not found" });
    }

    let orderedQuestions = questions;
    if (attempt.questionOrder && attempt.questionOrder.length > 0) {
      const orderMap = new Map();
      attempt.questionOrder.forEach((id, i) => orderMap.set(id.toString(), i));
      orderedQuestions = [...questions].sort((a, b) => {
        const posA = orderMap.has(a._id.toString()) ? orderMap.get(a._id.toString()) : 9999;
        const posB = orderMap.has(b._id.toString()) ? orderMap.get(b._id.toString()) : 9999;
        return posA - posB;
      });
    }

    res.json({
      examTitle: exam.title,
      accessCode: exam.accessCode,
      isLeaderboardPublished: exam.isLeaderboardPublished || false,
      isClosed: exam.isClosed || (exam.endAt && new Date() > new Date(exam.endAt)),
      startAt: exam.startAt,
      endAt: exam.endAt,
      settings: exam.settings || {},
      startedAt: attempt.startedAt,
      candidateName: attempt.candidateName,
      candidateRollNumber: attempt.candidateRollNumber,
      candidateYear: attempt.candidateYear,
      candidateBranch: attempt.candidateBranch,
      candidateSection: attempt.candidateSection,
      questionsList: orderedQuestions.map((q, idx) => ({
        _id: q._id,
        order: q.order || idx + 1,
        title: q.title,
        totalPoints: q.totalPoints,
        type: q.type,
      })),
    });
  } catch (err) {
    console.error("getAttemptLobby error:", err.message);
    res.status(500).json({ message: "Failed to fetch lobby details" });
  }
};

// POST /api/attempts/:attemptId/start - officially start the student's attempt timer atomically
export const startAttempt = async (req, res) => {
  try {
    const { attemptId } = req.params;
    if (!isValidObjectId(attemptId)) {
      return res.status(404).json({ message: "Attempt not found" });
    }

    const attempt = await Attempt.findById(attemptId)
      .select("_id exam startedAt status")
      .lean();
    if (!attempt) {
      return res.status(404).json({ message: "Attempt not found" });
    }

    const exam = await Exam.findById(attempt.exam)
      .select("startAt endAt isClosed")
      .lean();
    if (!exam) {
      return res.status(404).json({ message: "Exam not found" });
    }

    if (exam.startAt && new Date() < new Date(exam.startAt)) {
      return res.status(400).json({ message: "Exam has not started yet" });
    }

    if (exam.isClosed || (exam.endAt && new Date() > new Date(exam.endAt))) {
      return res.status(403).json({ message: "This exam has closed" });
    }

    let startedAt = attempt.startedAt;
    if (!startedAt) {
      const updated = await Attempt.findOneAndUpdate(
        { _id: attemptId, startedAt: null },
        { $set: { startedAt: new Date() } },
        { new: true, projection: "startedAt" }
      ).lean();
      startedAt = updated ? updated.startedAt : (await Attempt.findById(attemptId).select("startedAt").lean())?.startedAt;
    }

    res.json({ message: "Attempt started", startedAt });
  } catch (err) {
    console.error("startAttempt error:", err.message);
    res.status(500).json({ message: "Failed to start attempt" });
  }
};
