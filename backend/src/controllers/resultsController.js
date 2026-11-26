import mongoose from "mongoose";
import Exam from "../models/Exam.js";
import Attempt from "../models/Attempt.js";
import Question from "../models/Question.js";

const escapeRegex = (str) => (str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Organizer-only: detailed or paginated summary results for candidates in this exam
export const getExamResults = async (req, res) => {
  try {
    const { examId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(examId)) {
      return res.status(404).json({ message: "Exam not found" });
    }

    const exam = await Exam.findOne({ _id: examId, organizer: req.organizerId })
      .select("-settings.landingPage -settings.instructions")
      .lean();

    if (!exam) {
      return res.status(404).json({ message: "Exam not found" });
    }

    const isSummary = req.query.summary === "1" || req.query.summary === "true";
    const hasPagination = req.query.page !== undefined || req.query.limit !== undefined;
    const statusFilter = req.query.status || "all";
    const searchTerm = (req.query.search || "").trim();

    const attemptProjection = isSummary
      ? "_id candidateName candidateRollNumber candidateYear candidateSection candidateBranch totalScore totalTimeSeconds tabSwitchCount fullscreenExitCount pasteAttemptCount status startedAt completedAt createdAt"
      : "-questionRemainingTimes -questionOrder -attemptKey";

    const questionProjection = isSummary
      ? "_id type title totalPoints order"
      : "_id type title statement totalPoints order options";

    // Always compute exact status counts via fast index-covered countDocuments
    const [completedCount, inProgressCount, questions] = await Promise.all([
      Attempt.countDocuments({ exam: examId, status: "completed" }),
      Attempt.countDocuments({ exam: examId, status: "in_progress" }),
      Question.find({ exam: examId })
        .sort({ order: 1 })
        .select(questionProjection)
        .lean(),
    ]);

    const counts = {
      total: completedCount + inProgressCount,
      completed: completedCount,
      inProgress: inProgressCount,
    };

    if (hasPagination) {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
      const skip = (page - 1) * limit;

      const query = { exam: examId };
      if (statusFilter === "completed" || statusFilter === "in_progress") {
        query.status = statusFilter;
      }
      if (searchTerm) {
        const re = new RegExp(escapeRegex(searchTerm), "i");
        query.$or = [
          { candidateName: re },
          { candidateRollNumber: re },
          { candidateBranch: re },
          { candidateSection: re },
          { candidateYear: re },
        ];
      }

      const [filteredTotal, attempts] = await Promise.all([
        Attempt.countDocuments(query),
        Attempt.find(query)
          .sort({ status: 1, totalScore: -1, totalTimeSeconds: 1, createdAt: 1 })
          .skip(skip)
          .limit(limit)
          .select(attemptProjection)
          .lean(),
      ]);

      return res.json({
        exam,
        questions,
        attempts,
        counts,
        pagination: {
          page,
          limit,
          total: filteredTotal,
          totalPages: Math.max(1, Math.ceil(filteredTotal / limit)),
        },
      });
    }

    // Legacy non-paginated response (still lean & projected to save memory)
    const [completedAttempts, inProgressAttempts] = await Promise.all([
      Attempt.find({ exam: examId, status: "completed" })
        .sort({ totalScore: -1, totalTimeSeconds: 1 })
        .select(attemptProjection)
        .lean(),
      Attempt.find({ exam: examId, status: "in_progress" })
        .sort({ createdAt: 1 })
        .select(attemptProjection)
        .lean(),
    ]);

    const attempts = [...completedAttempts, ...inProgressAttempts];

    res.json({ exam, questions, attempts, counts });
  } catch (err) {
    console.error("getExamResults error:", err.message);
    res.status(500).json({ message: "Failed to fetch results" });
  }
};

// Public: leaderboard for a closed/published exam, identified by access code.
// Only basic ranking info - no answer content, no question details.
export const getPublicLeaderboard = async (req, res) => {
  try {
    const { accessCode } = req.params;
    const exam = await Exam.findOne({ accessCode: accessCode.toUpperCase() })
      .select("_id title isClosed endAt isLeaderboardPublished")
      .lean();
    if (!exam) {
      return res.status(404).json({ message: "Exam not found" });
    }

    const attempts = await Attempt.find({
      exam: exam._id,
      status: "completed",
    })
      .sort({ totalScore: -1, totalTimeSeconds: 1 })
      .limit(500)
      .select("candidateName candidateRollNumber totalScore totalTimeSeconds")
      .lean();

    const leaderboard = attempts.map((a, idx) => ({
      rank: idx + 1,
      candidateName: a.candidateName,
      candidateRollNumber: a.candidateRollNumber,
      totalScore: a.totalScore,
      totalTimeSeconds: a.totalTimeSeconds,
    }));

    res.set("Cache-Control", "public, max-age=5");
    res.json({
      examTitle: exam.title,
      isClosed: exam.isClosed || (exam.endAt && new Date() > new Date(exam.endAt)),
      isLeaderboardPublished: exam.isLeaderboardPublished || false,
      leaderboard,
    });
  } catch (err) {
    console.error("getPublicLeaderboard error:", err.message);
    res.status(500).json({ message: "Failed to fetch leaderboard" });
  }
};

// Organizer-only: permanently delete candidate participant attempt
export const deleteParticipantAttempt = async (req, res) => {
  try {
    const { examId, attemptId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(examId) || !mongoose.Types.ObjectId.isValid(attemptId)) {
      return res.status(404).json({ message: "Record not found" });
    }

    const ownsExam = await Exam.exists({ _id: examId, organizer: req.organizerId });
    if (!ownsExam) {
      return res.status(403).json({ message: "Not authorized to modify this exam or exam not found" });
    }

    const deleted = await Attempt.findOneAndDelete({ _id: attemptId, exam: examId })
      .select("_id")
      .lean();
    if (!deleted) {
      return res.status(404).json({ message: "Participant attempt record not found" });
    }

    res.json({ message: "Participant record deleted successfully", attemptId });
  } catch (err) {
    console.error("Delete participant error:", err.message);
    res.status(500).json({ message: "Failed to delete participant record" });
  }
};
