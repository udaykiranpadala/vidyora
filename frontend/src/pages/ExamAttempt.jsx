import { useState, useEffect, useCallback, useRef } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import Editor from "@monaco-editor/react";
import { attemptApi } from "../api/attempts";
import Button from "../components/Button";
import Timer from "../components/Timer";
import ThemeToggle from "../components/ThemeToggle";
import Navbar from "../components/Navbar";
import ExamInstructions from "../components/ExamInstructions";
import PreExamLandingPage from "../components/PreExamLandingPage";
import { VidyoraLogo } from "../components/VidyoraLogo";
import { useTheme } from "../context/ThemeContext";
import LightningLoader from "../components/LightningLoader";

const MONACO_LANG_MAP = {
  c: "c",
  cpp: "cpp",
  java: "java",
  python: "python",
  javascript: "javascript",
  go: "go",
  rust: "rust",
};

const normalizeEditorLang = (lang) => {
  const l = (lang || "").toLowerCase().trim();
  if (l === "c++" || l === "cpp17" || l === "cpp20") return "cpp";
  if (l === "py" || l === "python3") return "python";
  if (l === "js" || l === "node") return "javascript";
  return l;
};

const STARTER_FILES = {
  java: {
    fileName: "solution.java",
    code: [
      "class solution {",
      "    public static void main(String[] args) {",
      "",
      "        // Write your code here",
      "",
      "    }",
      "}",
    ].join("\n"),
  },
  c: {
    fileName: "solution.c",
    code: [
      "#include <stdio.h>",
      "",
      "int main() {",
      "",
      "    // Write your code here",
      "",
      "    return 0;",
      "}",
    ].join("\n"),
  },
  cpp: {
    fileName: "solution.cpp",
    code: [
      "#include <iostream>",
      "using namespace std;",
      "",
      "int main() {",
      "",
      "    // Write your code here",
      "",
      "    return 0;",
      "}",
    ].join("\n"),
  },
  python: {
    fileName: "solution.py",
    code: "# Write your code here",
  },
};

const getVirtualFileName = (lang) => STARTER_FILES[normalizeEditorLang(lang)]?.fileName || null;

const getDefaultStarterCode = (questionObj, lang) => {
  const starter = STARTER_FILES[normalizeEditorLang(lang)];
  if (starter) return starter.code;
  return questionObj?.starterCode?.[lang] || "";
};

const getQuestionDisplayLabel = (item, idx, settings) => {
  const showNum = settings.showQuestionNumbers !== false;
  const showTitle = settings.showQuestionTitles !== false;
  const showPts = settings.showMarks !== false;

  let parts = [];
  if (showNum && showTitle) {
    parts.push(`Question ${idx + 1}: ${item.title}`);
  } else if (showNum) {
    parts.push(`Question ${idx + 1}`);
  } else if (showTitle) {
    parts.push(item.title);
  } else {
    parts.push(`Question ${idx + 1}`);
  }

  if (showPts) {
    parts.push(`(${item.totalPoints || 0} pts)`);
  }

  return parts.join(" ");
};

export default function ExamAttempt() {
  const { attemptId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();

  // Core Exam State
  const [questionIndex, setQuestionIndex] = useState(0);
  const [question, setQuestion] = useState(null);
  const [totalQuestions, setTotalQuestions] = useState(0);
  const [questionList, setQuestionList] = useState([]);
  const [settings, setSettings] = useState({});
  const [answers, setAnswers] = useState([]); // Array of existing answers
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [globalTimeLeft, setGlobalTimeLeft] = useState(3600); // seconds left

  // Lobby States
  const [isLobby, setIsLobby] = useState(true);
  const [hasPassedLandingPage, setHasPassedLandingPage] = useState(false);
  const [lobbyData, setLobbyData] = useState(null);
  const [lobbyLoading, setLobbyLoading] = useState(true);
  const [lobbyError, setLobbyError] = useState("");
  const [lobbyCountdown, setLobbyCountdown] = useState(0);
  const [examAccessCode, setExamAccessCode] = useState("");
  const [isLeaderboardPublished, setIsLeaderboardPublished] = useState(false);
  const [examTitleState, setExamTitleState] = useState("");

  // Candidate Profile State
  const [candidateNameState, setCandidateNameState] = useState("");
  const [candidateRollNumberState, setCandidateRollNumberState] = useState("");

  // MCQ State
  const [selectedOption, setSelectedOption] = useState(null);

  // Coding State
  const [code, setCode] = useState("");
  const [language, setLanguage] = useState("python");
  const [runResults, setRunResults] = useState(null);
  const [selectedTestCaseIdx, setSelectedTestCaseIdx] = useState(0);
  const [running, setRunning] = useState(false);
  const [consoleTab, setConsoleTab] = useState("testcases"); // "testcases" | "output"
  const [editorTheme, setEditorTheme] = useState("vs-dark");
  const [editorFontSize, setEditorFontSize] = useState(14);
  const [editorFullscreen, setEditorFullscreen] = useState(false);
  const [showMobileMap, setShowMobileMap] = useState(false);
  const [mobileCodingTab, setMobileCodingTab] = useState("problem"); // "problem" | "editor" | "console"
  const [showResetCodeModal, setShowResetCodeModal] = useState(false);

  const { theme } = useTheme();

  // UI state
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [autoSaveStatus, setAutoSaveStatus] = useState("Saved");
  const [visitedQuestions, setVisitedQuestions] = useState(new Set([0]));
  const [markedQuestions, setMarkedQuestions] = useState(new Set());
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [showFullscreenWarning, setShowFullscreenWarning] = useState(false);
  const [securityModalMsg, setSecurityModalMsg] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [currentQuestionOpen, setCurrentQuestionOpen] = useState(false);

  // Anti-cheat status
  const [warnings, setWarnings] = useState(0);
  const [fullscreenExited, setFullscreenExited] = useState(false);

  // Time & Session tracking refs
  const questionStartTime = useRef(Date.now());
  const autoSaveTimerRef = useRef(null);
  const backupTimerRef = useRef(null);
  const editorRef = useRef(null);
  const submitAnswerDraftRef = useRef(null);
  const questionCacheRef = useRef(new Map());
  const codeByQuestionLangRef = useRef(new Map());
  const initialLoadedRef = useRef(false);
  const dirtyQuestionRef = useRef(false);
  const isSubmittingRef = useRef(false);
  const finishingRef = useRef(false);
  const answersRef = useRef([]);
  const latestStateRef = useRef({
    question: null,
    code: "",
    language: "python",
    selectedOption: null,
  });
  const warningsRef = useRef(0);
  const examMetaRef = useRef({
    examTitleState: "",
    examAccessCode: "",
    isLeaderboardPublished: false,
  });
  const [questionLoading, setQuestionLoading] = useState(false);
  const timeWarningShownCountRef = useRef(
    parseInt(sessionStorage.getItem(`time_warning_shown_${attemptId}`) || "0", 10)
  );

  // Keep refs synchronized for stable callbacks and intervals without listener thrashing
  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);

  useEffect(() => {
    latestStateRef.current = { question, code, language, selectedOption };
  }, [question, code, language, selectedOption]);

  useEffect(() => {
    warningsRef.current = warnings;
  }, [warnings]);

  useEffect(() => {
    examMetaRef.current = { examTitleState, examAccessCode, isLeaderboardPublished };
  }, [examTitleState, examAccessCode, isLeaderboardPublished]);

  // Sync Monaco editor theme with app theme
  useEffect(() => {
    setEditorTheme(theme === "light" || theme === "bright" ? "vs" : "vs-dark");
  }, [theme]);

  // Auto-dismiss security alerts after 5 seconds (no user acknowledgment required)
  useEffect(() => {
    if (!securityModalMsg) return;
    const timer = setTimeout(() => setSecurityModalMsg(""), 5000);
    return () => clearTimeout(timer);
  }, [securityModalMsg]);

  // Sync online state using a ref to always invoke the latest syncLocalBackup
  const syncLocalBackupRef = useRef(null);
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      setAutoSaveStatus("Syncing local changes...");
      syncLocalBackupRef.current?.();
    };
    const handleOffline = () => {
      setIsOnline(false);
      setAutoSaveStatus("Offline - Saving locally");
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  // Auto-complete attempt via beacon when student closes browser mid-exam
  useEffect(() => {
    if (isLobby) return; // Don't fire if still in lobby (exam not started)
    const handleBeforeUnload = () => {
      if (!attemptId) return;
      const baseUrl = (import.meta.env.VITE_API_URL || "http://localhost:5000/api").replace(/\/$/, "");
      const url = baseUrl.endsWith("/api")
        ? `${baseUrl}/attempts/${attemptId}/complete`
        : `${baseUrl}/api/attempts/${attemptId}/complete`;
      navigator.sendBeacon(url, new Blob([JSON.stringify({ autoSubmitted: true })], { type: "application/json" }));
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [attemptId, isLobby]);

  // Offline local backups
  const getLocalBackupKey = useCallback(() => `exam_attempt_backup_${attemptId}`, [attemptId]);

  const clearQuestionFromLocalBackup = useCallback(
    (qId) => {
      if (!qId) return;
      try {
        const key = getLocalBackupKey();
        const backupData = JSON.parse(localStorage.getItem(key)) || {};
        if (backupData[qId]) {
          delete backupData[qId];
          if (Object.keys(backupData).length === 0) {
            localStorage.removeItem(key);
          } else {
            localStorage.setItem(key, JSON.stringify(backupData));
          }
        }
      } catch (_) {}
    },
    [getLocalBackupKey]
  );

  const saveLocalBackup = useCallback(
    (activeCode, mcqOpt, activeLang) => {
      const q = latestStateRef.current.question;
      if (!q) return;
      try {
        const key = getLocalBackupKey();
        const backupData = JSON.parse(localStorage.getItem(key)) || {};
        const resolvedLang = activeLang ?? latestStateRef.current.language;
        const langMap = codeByQuestionLangRef.current.get(q._id) || {};
        if (q.type === "coding" && resolvedLang) {
          langMap[resolvedLang] = activeCode ?? "";
          codeByQuestionLangRef.current.set(q._id, langMap);
        }
        backupData[q._id] = {
          type: q.type,
          code: activeCode,
          language: resolvedLang,
          fileName: q.type === "coding" ? getVirtualFileName(resolvedLang) : null,
          codeByLang: q.type === "coding" ? { ...langMap } : undefined,
          selectedOption: mcqOpt,
          timestamp: Date.now(),
        };
        localStorage.setItem(key, JSON.stringify(backupData));
        setAutoSaveStatus("Unsaved changes (local backup)");
      } catch (e) {
        console.error("Local backup write failed", e);
      }
    },
    [getLocalBackupKey]
  );

  const scheduleLocalBackup = useCallback(
    (activeCode, mcqOpt, activeLang) => {
      if (backupTimerRef.current) clearTimeout(backupTimerRef.current);
      backupTimerRef.current = setTimeout(() => {
        saveLocalBackup(activeCode, mcqOpt, activeLang);
      }, 300);
    },
    [saveLocalBackup]
  );

  const syncLocalBackup = useCallback(async () => {
    try {
      const key = getLocalBackupKey();
      const backupData = JSON.parse(localStorage.getItem(key));
      if (!backupData || Object.keys(backupData).length === 0) {
        setAutoSaveStatus("Saved");
        return;
      }

      for (const qId of Object.keys(backupData)) {
        const item = backupData[qId];
        const qType = item.type || (item.code !== undefined && item.code !== "" ? "coding" : "mcq");
        const lang = qType === "coding" ? item.language || "python" : "";
        await attemptApi.submitAnswer(attemptId, {
          questionId: qId,
          type: qType,
          selectedOptionIndex: qType === "mcq" ? item.selectedOption : null,
          code: qType === "coding" ? item.code || "" : "",
          language: lang,
          fileName: qType === "coding" ? getVirtualFileName(lang) : null,
          timeTakenSeconds: 5,
          autoSubmitted: false,
          isDraft: qType === "coding",
        });
      }

      localStorage.removeItem(key);
      setAutoSaveStatus("Synced to Cloud");
      setTimeout(() => setAutoSaveStatus("Saved"), 3000);
    } catch (err) {
      console.error("Auto sync back failed", err);
      setAutoSaveStatus("Offline backup retained");
    }
  }, [attemptId, getLocalBackupKey]);

  syncLocalBackupRef.current = syncLocalBackup;

  const applyQuestionState = useCallback(
    (q, idx, currentAnswers) => {
      let localBackup = {};
      try {
        localBackup = JSON.parse(localStorage.getItem(getLocalBackupKey())) || {};
      } catch {
        localBackup = {};
      }
      const backupItem = localBackup[q._id];
      const answeredRecord = currentAnswers.find((a) => a.question === q._id);

      setQuestion(q);
      if (q.type === "mcq") {
        if (backupItem && backupItem.selectedOption !== undefined) {
          setSelectedOption(backupItem.selectedOption);
        } else if (answeredRecord) {
          setSelectedOption(answeredRecord.selectedOptionIndex);
        }
      } else {
        const allowedLangs = q.allowedLanguages || ["python"];
        const existingLangMap = codeByQuestionLangRef.current.get(q._id) || {};
        if (answeredRecord?.language && answeredRecord.code !== undefined) {
          if (existingLangMap[answeredRecord.language] === undefined) {
            existingLangMap[answeredRecord.language] = answeredRecord.code;
          }
        }
        if (backupItem?.codeByLang) {
          Object.assign(existingLangMap, backupItem.codeByLang);
        } else if (backupItem?.language && backupItem.code !== undefined) {
          existingLangMap[backupItem.language] = backupItem.code;
        }

        const lastSelectedLang =
          backupItem?.language || answeredRecord?.language || allowedLangs[0] || "python";
        const resolvedCode =
          existingLangMap[lastSelectedLang] !== undefined
            ? existingLangMap[lastSelectedLang]
            : answeredRecord?.language === lastSelectedLang && answeredRecord.code !== undefined
            ? answeredRecord.code
            : getDefaultStarterCode(q, lastSelectedLang);

        existingLangMap[lastSelectedLang] = resolvedCode;
        codeByQuestionLangRef.current.set(q._id, existingLangMap);

        setLanguage(lastSelectedLang);
        setCode(resolvedCode);
      }

      dirtyQuestionRef.current = Boolean(backupItem);
      questionStartTime.current = Date.now();
      setVisitedQuestions((prev) => {
        if (prev.has(idx)) return prev;
        const next = new Set(prev);
        next.add(idx);
        return next;
      });
    },
    [getLocalBackupKey]
  );

  // Load question and exam state (caches visited questions in memory to avoid redundant fetches & remounts)
  const loadQuestion = useCallback(
    async (idx) => {
      setSelectedOption(null);
      setRunResults(null);
      setSelectedTestCaseIdx(0);
      setSubmitError("");

      // Fast path: question already cached in session memory -> 0 API calls, 0ms switch
      if (initialLoadedRef.current && questionCacheRef.current.has(idx)) {
        applyQuestionState(questionCacheRef.current.get(idx), idx, answersRef.current);
        setLoading(false);
        setQuestionLoading(false);
        return;
      }

      if (!initialLoadedRef.current) {
        setLoading(true);
      } else {
        setQuestionLoading(true);
      }

      try {
        const res = await attemptApi.getQuestion(attemptId, idx);
        const {
          question: q,
          totalQuestions: t,
          settings: s,
          startedAt: start,
          answers: ans,
          questionList: ql,
          questionRemainingTimes: qrt,
          tabSwitchCount,
          fullscreenExitCount,
          pasteAttemptCount,
          candidateName: cName,
          candidateRollNumber: cRoll,
        } = res.data;

        questionCacheRef.current.set(idx, q);

        if (!initialLoadedRef.current) {
          if (cName) setCandidateNameState(cName);
          if (cRoll) setCandidateRollNumberState(cRoll);

          if (qrt) {
            Object.entries(qrt).forEach(([qId, secs]) => {
              localStorage.setItem(`timer_left_${qId}`, String(secs));
            });
          }

          setTotalQuestions(t);
          setSettings(s);
          setAnswers(ans);
          answersRef.current = ans;
          setQuestionList(ql || []);
          setWarnings(
            (tabSwitchCount || 0) + (fullscreenExitCount || 0) + (pasteAttemptCount || 0)
          );

          if (start && s.duration) {
            const elapsed = (Date.now() - new Date(start).getTime()) / 1000;
            let remaining = s.duration * 60 - elapsed;

            if (res.data.endAt) {
              const absoluteRemaining =
                (new Date(res.data.endAt).getTime() - Date.now()) / 1000;
              remaining = Math.min(remaining, absoluteRemaining);
            }

            setGlobalTimeLeft(Math.max(0, Math.round(remaining)));
          }
          initialLoadedRef.current = true;
        }

        applyQuestionState(q, idx, initialLoadedRef.current ? answersRef.current : ans);
      } catch (err) {
        console.error(err);
        if (err.response?.status === 403) {
          navigate(`/exam-complete`);
        }
      } finally {
        setLoading(false);
        setQuestionLoading(false);
      }
    },
    [attemptId, navigate, applyQuestionState]
  );

  const formatLobbyTime = (secs) => {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    if (h > 0) {
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  const loadLobby = useCallback(async () => {
    setLobbyLoading(true);
    setLobbyError("");
    try {
      const res = await attemptApi.getLobby(attemptId);
      const { examTitle, isClosed, startAt, endAt, settings: s, startedAt: start, accessCode, isLeaderboardPublished: lbPublished, candidateName: cName, candidateRollNumber: cRoll } = res.data;
      
      setLobbyData(res.data);
      setSettings(s);
      if (accessCode) setExamAccessCode(accessCode);
      if (lbPublished !== undefined) setIsLeaderboardPublished(lbPublished);
      if (examTitle) setExamTitleState(examTitle);
      if (cName) setCandidateNameState(cName);
      if (cRoll) setCandidateRollNumberState(cRoll);
      
      if (start) {
        setIsLobby(false);
        return;
      }
      
      if (isClosed || (endAt && new Date() > new Date(endAt))) {
        setLobbyError("This exam has ended. You can no longer start or attempt this exam.");
        return;
      }
      
      if (startAt) {
        const diff = Math.floor((new Date(startAt).getTime() - Date.now()) / 1000);
        setLobbyCountdown(Math.max(0, diff));
      } else {
        setLobbyCountdown(0);
      }
    } catch (err) {
      console.error(err);
      setLobbyError(err.response?.data?.message || "Failed to load exam lobby details.");
    } finally {
      setLobbyLoading(false);
    }
  }, [attemptId]);

  useEffect(() => {
    loadLobby();
  }, [attemptId, loadLobby]);

  useEffect(() => {
    if (!isLobby) {
      loadQuestion(questionIndex);
    }
  }, [questionIndex, loadQuestion, isLobby]);

  // Lobby countdown timer tick
  useEffect(() => {
    if (!isLobby || lobbyCountdown <= 0) return;
    const timer = setInterval(() => {
      setLobbyCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [isLobby, lobbyCountdown]);

  const handleStartExam = async () => {
    setSubmitting(true);
    try {
      await attemptApi.start(attemptId);
      setIsLobby(false);
    } catch (err) {
      alert(err.response?.data?.message || "Failed to start assessment");
    } finally {
      setSubmitting(false);
    }
  };

  const handleEditorMount = (editor) => {
    editorRef.current = editor;

    // Zoom & Anti-Cheat keyboard shortcuts inside Monaco Editor
    editor.onKeyDown((e) => {
      const browserEvt = e.browserEvent;
      const key = (browserEvt?.key || "").toLowerCase();
      const isCmdOrCtrl = e.ctrlKey || e.metaKey;

      if (isCmdOrCtrl) {
        if (key === "c") {
          e.preventDefault();
          e.stopPropagation();
          triggerAntiCheatWarning("copy_attempt", "Security Alert: Copying text (Ctrl+C) is strictly prohibited during the assessment.");
          return;
        }
        if (key === "v") {
          e.preventDefault();
          e.stopPropagation();
          triggerAntiCheatWarning("paste_attempt", "Security Alert: Pasting text (Ctrl+V) is strictly prohibited during the assessment.");
          return;
        }
        if (key === "x") {
          e.preventDefault();
          e.stopPropagation();
          triggerAntiCheatWarning("cut_attempt", "Security Alert: Cutting text (Ctrl+X) is strictly prohibited during the assessment.");
          return;
        }
        if (key === "+" || key === "=") {
          e.preventDefault();
          e.stopPropagation();
          setEditorFontSize((prev) => Math.min(30, prev + 1));
          return;
        }
        if (key === "-") {
          e.preventDefault();
          e.stopPropagation();
          setEditorFontSize((prev) => Math.max(10, prev - 1));
          return;
        }
      }
    });

    // Zoom mouse wheel inside Monaco
    editor.onMouseWheel((e) => {
      if (e.browserEvent.ctrlKey) {
        e.preventDefault();
        e.stopPropagation();
        if (e.deltaY < 0) {
          setEditorFontSize((prev) => Math.min(30, prev + 1));
        } else if (e.deltaY > 0) {
          setEditorFontSize((prev) => Math.max(10, prev - 1));
        }
      }
    });

    // Block paste fallback inside Monaco
    editor.onDidPaste(() => {
      editor.trigger("source", "undo");
      triggerAntiCheatWarning("paste_attempt", "Security Notice: Pasting content inside the code editor is strictly prohibited.");
    });
  };

  // Global exam countdown timer
  useEffect(() => {
    if (loading) return;
    const timer = setInterval(() => {
      setGlobalTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          handleGlobalTimerExpire();
          return 0;
        }

        const nextTime = prev - 1;

        // Configurable time warning popup
        const enableTimeWarning = settings.enableTimeWarning !== false;
        const warningMinutes = Number(settings.timeWarningMinutes) || 5;
        const maxCount = Number(settings.timeWarningCount) || 1;

        if (enableTimeWarning && maxCount > 0) {
          const warningSeconds = warningMinutes * 60;
          if (nextTime <= warningSeconds && nextTime > 0 && timeWarningShownCountRef.current < maxCount) {
            const diff = warningSeconds - nextTime;
            // Fire popup at exact warning threshold (diff === 0) or every 60 seconds after if maxCount > 1
            if (diff >= 0 && diff % 60 === 0) {
              setSecurityModalMsg(`Notice: You have ${warningMinutes} minute${warningMinutes === 1 ? "" : "s"} remaining to complete your exam.`);
              timeWarningShownCountRef.current += 1;
              if (attemptId) {
                sessionStorage.setItem(`time_warning_shown_${attemptId}`, String(timeWarningShownCountRef.current));
              }
            }
          }
        }

        return nextTime;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [loading, settings.enableTimeWarning, settings.timeWarningMinutes, settings.timeWarningCount, attemptId]);

  // Stable Auto-Save interval (does NOT reset on keystrokes; only fires when answer is dirty)
  useEffect(() => {
    if (loading || isLobby) return;
    autoSaveTimerRef.current = setInterval(() => {
      if (!isOnline || !dirtyQuestionRef.current || isSubmittingRef.current) return;
      const { question: q, code: c, language: lang, selectedOption: selOpt } = latestStateRef.current;
      if (!q) return;

      setAutoSaveStatus("Saving...");
      const timeTakenSeconds = Math.round((Date.now() - questionStartTime.current) / 1000);
      let remainingSeconds = undefined;
      const localSecs = localStorage.getItem(`timer_left_${q._id}`);
      if (localSecs !== null) {
        remainingSeconds = parseInt(localSecs, 10);
      }

      attemptApi
        .submitAnswer(attemptId, {
          questionId: q._id,
          type: q.type,
          selectedOptionIndex: q.type === "mcq" ? selOpt : null,
          code: q.type === "coding" ? c : "",
          language: q.type === "coding" ? lang : "",
          fileName: q.type === "coding" ? getVirtualFileName(lang) : null,
          timeTakenSeconds,
          autoSubmitted: false,
          isDraft: true,
          remainingSeconds,
        })
        .then(() => {
          dirtyQuestionRef.current = false;
          clearQuestionFromLocalBackup(q._id);
          setAnswers((prev) => {
            const next = [...prev];
            const idx = next.findIndex((a) => a.question === q._id);
            const record = {
              question: q._id,
              type: q.type,
              selectedOptionIndex: q.type === "mcq" ? selOpt : null,
              code: q.type === "coding" ? c : "",
              language: q.type === "coding" ? lang : "",
              fileName: q.type === "coding" ? getVirtualFileName(lang) : null,
            };
            if (idx > -1) next[idx] = { ...next[idx], ...record };
            else next.push(record);
            return next;
          });
          setAutoSaveStatus("Saved");
        })
        .catch(() => {
          setAutoSaveStatus("Saving failed");
        });
    }, 45000);

    return () => clearInterval(autoSaveTimerRef.current);
  }, [loading, isLobby, isOnline, attemptId, clearQuestionFromLocalBackup]);

  const handleGlobalTimerExpire = async () => {
    if (finishingRef.current) return;
    finishingRef.current = true;
    setAutoSaveStatus("Timer expired. Submitting...");
    try {
      if (isOnline && dirtyQuestionRef.current && latestStateRef.current.question) {
        await submitAnswerDraft(false, true).catch(() => {});
      }
      await attemptApi.complete(attemptId);
      localStorage.removeItem(getLocalBackupKey());
      navigate("/exam-complete", {
        state: {
          examTitle: examTitleState,
          autoSubmitted: true,
          accessCode: examAccessCode,
          isLeaderboardPublished,
        },
      });
    } catch {
      navigate("/exam-complete", { state: { accessCode: examAccessCode, isLeaderboardPublished } });
    }
  };

  const submitAnswerDraft = async (goNext = true, isDraftNavigation = false) => {
    if (!question || isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setSubmitting(true);
    setSubmitError("");
    setAutoSaveStatus("Saving...");

    const timeTakenSeconds = Math.round((Date.now() - questionStartTime.current) / 1000);
    let remainingSeconds = undefined;
    const localSecs = localStorage.getItem(`timer_left_${question._id}`);
    if (localSecs !== null) {
      remainingSeconds = parseInt(localSecs, 10);
    }

    try {
      if (isOnline) {
        await attemptApi.submitAnswer(attemptId, {
          questionId: question._id,
          type: question.type,
          selectedOptionIndex: selectedOption,
          code: code,
          language: language,
          fileName: question.type === "coding" ? getVirtualFileName(language) : null,
          timeTakenSeconds,
          autoSubmitted: false,
          isDraft: isDraftNavigation,
          remainingSeconds,
        });
        dirtyQuestionRef.current = false;
        clearQuestionFromLocalBackup(question._id);
        setAutoSaveStatus("Saved");
      } else {
        saveLocalBackup(code, selectedOption, language);
      }

      // Update local answers copy to keep navigator state updated
      setAnswers((prev) => {
        const next = [...prev];
        const idx = next.findIndex((a) => a.question === question._id);
        const record = {
          question: question._id,
          type: question.type,
          selectedOptionIndex: selectedOption,
          code,
          language,
          fileName: question.type === "coding" ? getVirtualFileName(language) : null,
        };
        if (idx > -1) {
          next[idx] = { ...next[idx], ...record };
        } else {
          next.push(record);
        }
        return next;
      });

      if (goNext) {
        handleNextQuestion();
      }
    } catch (err) {
      console.error(err);
      saveLocalBackup(code, selectedOption, language);
      setSubmitError(
        err.response?.data?.message || "An error occurred while saving your answer. Please try again."
      );
      setAutoSaveStatus("Error Saving");
    } finally {
      isSubmittingRef.current = false;
      setSubmitting(false);
    }
  };

  submitAnswerDraftRef.current = submitAnswerDraft;

  const handleQuestionTimerExpire = useCallback(() => {
    if (settings.singleQuestionMode) {
      submitAnswerDraftRef.current?.(false, true);
      setCurrentQuestionOpen(false);
    } else {
      submitAnswerDraftRef.current?.(true, false);
    }
  }, [settings.singleQuestionMode]);

  const handleNextQuestion = () => {
    const nextIdx = questionIndex + 1;
    if (nextIdx < totalQuestions) {
      setQuestionIndex(nextIdx);
    } else {
      setShowReviewModal(true);
    }
  };

  const handlePrevQuestion = async () => {
    const prevIdx = questionIndex - 1;
    if (prevIdx >= 0 && question) {
      if (dirtyQuestionRef.current || settings.enablePerQuestionTimer) {
        try {
          await submitAnswerDraft(false, true);
        } catch (e) {
          console.error("Failed to save draft on prev question:", e);
        }
      }
      setQuestionIndex(prevIdx);
    }
  };

  const handleNavigateToQuestion = async (idx) => {
    if (idx === questionIndex || !question) return;
    if (dirtyQuestionRef.current || settings.enablePerQuestionTimer) {
      try {
        await submitAnswerDraft(false, true);
      } catch (e) {
        console.error("Failed to save draft on navigation:", e);
      }
    }
    setQuestionIndex(idx);
  };

  const handleRunCode = async () => {
    if (!question || running) return;
    setRunning(true);
    setConsoleTab("output");
    setRunResults(null);
    setSelectedTestCaseIdx(0);
    try {
      const activeLang = language || question.allowedLanguages?.[0] || "python";
      const res = await attemptApi.runCode(attemptId, {
        questionId: question._id,
        code: code || "",
        language: activeLang,
        fileName: getVirtualFileName(activeLang),
      });
      setRunResults(res.data.results || []);
    } catch (err) {
      const errMsg = err.response?.data?.message || 
        (err.response?.status === 429
          ? "Execution server is currently busy grading other submissions. Please wait a few seconds and try again."
          : "Could not execute code: Code execution service is temporarily unavailable. Please check system status.");
      setRunResults([{ passed: false, error: errMsg }]);
    } finally {
      setRunning(false);
    }
  };

  const finishExam = async () => {
    if (finishingRef.current) return;
    finishingRef.current = true;
    setShowReviewModal(false);
    setLoading(true);
    try {
      if (isOnline && dirtyQuestionRef.current && latestStateRef.current.question) {
        await submitAnswerDraft(false, false);
      }
      await syncLocalBackup();
      await attemptApi.complete(attemptId);
      localStorage.removeItem(getLocalBackupKey());
      navigate("/exam-complete", {
        state: {
          examTitle: examTitleState,
          accessCode: examAccessCode,
          isLeaderboardPublished,
        },
      });
    } catch {
      finishingRef.current = false;
      setSubmitError("Failed to finalize exam submission. Please check connection.");
      setLoading(false);
    }
  };

  // Anti-Cheat Events (stable callback — uses refs so listeners are never churned)
  const triggerAntiCheatWarning = useCallback(
    async (type, msg) => {
      try {
        const res = await attemptApi.logEvent(attemptId, type);
        const totalWarnings = res.data.totalWarnings || warningsRef.current + 1;
        setWarnings(totalWarnings);

        if (res.data.autoSubmitted) {
          const meta = examMetaRef.current;
          navigate("/exam-complete", {
            state: {
              examTitle: meta.examTitleState,
              autoSubmitted: true,
              accessCode: meta.examAccessCode,
              isLeaderboardPublished: meta.isLeaderboardPublished,
            },
          });
          return;
        }

        setSecurityModalMsg(msg + ` (Warning ${totalWarnings} / ${settings.warningLimit || 3})`);
      } catch {
        console.error("Anti-cheat sync failed");
      }
    },
    [attemptId, settings.warningLimit, navigate]
  );

  // Request Fullscreen helper
  const requestFullscreenMode = () => {
    const el = document.documentElement;
    if (el.requestFullscreen) {
      el.requestFullscreen().then(() => {
        setShowFullscreenWarning(false);
        setFullscreenExited(false);
      }).catch(() => {
        setShowFullscreenWarning(true);
      });
    }
  };

  // ── EFFECT 1: Fullscreen + tab-switch guards (conditional on exam settings) ──
  useEffect(() => {
    if (loading || !settings.enableFullScreen) return;

    // Visibility (Tab Switches)
    const handleVisibility = () => {
      if (document.hidden) {
        triggerAntiCheatWarning("tab_switch", "Security Alert: Tab switching, window swapping, or minimizing is strictly prohibited.");
      }
    };

    // Fullscreen Changes
    const handleFullscreen = () => {
      if (!document.fullscreenElement) {
        setFullscreenExited(true);
        setShowFullscreenWarning(true);
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    document.addEventListener("fullscreenchange", handleFullscreen);

    // Initial fullscreen check
    if (!document.fullscreenElement && !fullscreenExited) {
      setShowFullscreenWarning(true);
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      document.removeEventListener("fullscreenchange", handleFullscreen);
    };
  }, [loading, settings.enableFullScreen, triggerAntiCheatWarning, fullscreenExited]);

  // ── EFFECT 2: Copy / Paste / Cut / Right-click protection — ALWAYS ON during exam ──
  useEffect(() => {
    if (loading) return;

    // Block right-click context menu
    const handleContextMenu = (e) => {
      e.preventDefault();
    };

    // Block copy/paste/cut/select-all keyboard shortcuts globally
    const handleKeyDown = (e) => {
      const key = (e.key || "").toLowerCase();
      const isCmdOrCtrl = e.ctrlKey || e.metaKey;

      if (isCmdOrCtrl && key === "c") {
        e.preventDefault();
        e.stopPropagation();
        triggerAntiCheatWarning("copy_attempt", "Security Alert: Copying text (Ctrl+C) is strictly prohibited during the assessment.");
        return;
      }
      if (isCmdOrCtrl && key === "v") {
        e.preventDefault();
        e.stopPropagation();
        triggerAntiCheatWarning("paste_attempt", "Security Alert: Pasting text (Ctrl+V) is strictly prohibited during the assessment.");
        return;
      }
      if (isCmdOrCtrl && key === "x") {
        e.preventDefault();
        e.stopPropagation();
        triggerAntiCheatWarning("cut_attempt", "Security Alert: Cutting text (Ctrl+X) is strictly prohibited during the assessment.");
        return;
      }
      if (isCmdOrCtrl && key === "a") {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (
        e.key === "F12" ||
        (isCmdOrCtrl && e.shiftKey && (key === "i" || key === "j" || key === "c")) ||
        (isCmdOrCtrl && key === "u")
      ) {
        e.preventDefault();
        e.stopPropagation();
        triggerAntiCheatWarning("tab_switch", "Security Alert: Developer tools and source inspection shortcuts are strictly prohibited.");
        return;
      }
      if (e.key === "PrintScreen") {
        e.preventDefault();
        triggerAntiCheatWarning("fullscreen_exit", "Security Alert: Taking screenshots is prohibited during the assessment.");
        return;
      }
    };

    // Block copy/cut/paste events at the document level & trigger security warning
    const handleClipboardAction = (e) => {
      e.preventDefault();
      const type = e.type === "copy" ? "copy_attempt" : e.type === "cut" ? "cut_attempt" : "paste_attempt";
      const actionName = e.type.toUpperCase();
      triggerAntiCheatWarning(type, `Security Alert: ${actionName} operation is strictly prohibited during the assessment.`);
    };

    document.addEventListener("contextmenu", handleContextMenu);
    document.addEventListener("copy", handleClipboardAction);
    document.addEventListener("cut", handleClipboardAction);
    document.addEventListener("paste", handleClipboardAction);
    window.addEventListener("keydown", handleKeyDown, true);

    return () => {
      document.removeEventListener("contextmenu", handleContextMenu);
      document.removeEventListener("copy", handleClipboardAction);
      document.removeEventListener("cut", handleClipboardAction);
      document.removeEventListener("paste", handleClipboardAction);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [loading, triggerAntiCheatWarning]);

  // Toggle editor fullscreen wrapper
  const toggleEditorFullscreen = () => {
    setEditorFullscreen(!editorFullscreen);
  };

  if (!isLobby && loading) {
    return (
      <LightningLoader fullScreen={true} text="SETTING UP ASSESSMENT ENVIRONMENT..." size="md" />
    );
  }

  if (!isLobby && !question) {
    return (
      <div className="min-h-screen bg-paper flex flex-col">
        <Navbar />
        <div className="flex-1 flex flex-col items-center justify-center text-danger px-4 text-center">
          <span className="text-3xl mb-4">⚠️</span>
          <p className="font-semibold text-lg">No question details available. Please contact your organizer or refresh the page.</p>
        </div>
      </div>
    );
  }

  // Format countdown string
  const formatTime = (secs) => {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  const answeredCount = answers.length;
  const remainingCount = totalQuestions - answeredCount;
  const isQuestionAnswered = (qId) => answers.some((a) => a.question === qId);
  const isQuestionMarked = (qId) => markedQuestions.has(qId);
  const isQuestionVisited = (idx) => visitedQuestions.has(idx);

  const getRemainingSeconds = (qId, limit) => {
    try {
      const saved = localStorage.getItem(`timer_left_${qId}`);
      if (saved !== null) {
        return parseInt(saved, 10);
      }
    } catch (e) {
      console.error(e);
    }
    return limit;
  };

  const isQuestionTimeExpired = question?.timerSeconds > 0 && getRemainingSeconds(question?._id, question.timerSeconds) <= 0;

  if (isLobby) {
    if (lobbyLoading) {
      return (
        <LightningLoader fullScreen={true} text="PREPARING ASSESSMENT LOBBY..." size="md" />
      );
    }

    if (lobbyError) {
      return (
        <div className="min-h-screen bg-paper flex flex-col">
          <Navbar />
          <div className="flex-1 flex flex-col items-center justify-center text-danger px-4 text-center">
            <span className="text-3xl mb-4">⚠️</span>
            <p className="font-semibold text-lg">{lobbyError}</p>
          </div>
        </div>
      );
    }

    if (settings?.landingPage?.enabled && !hasPassedLandingPage) {
      return (
        <PreExamLandingPage
          config={settings.landingPage}
          candidateName={candidateNameState || location.state?.candidateName || lobbyData?.candidateName || ""}
          examTitle={lobbyData?.examTitle || settings?.examTitle || ""}
          onContinue={() => setHasPassedLandingPage(true)}
        />
      );
    }

    return (
      <ExamInstructions
        examTitle={lobbyData.examTitle}
        totalQuestions={lobbyData.questionsList?.length || 0}
        settings={settings}
        candidateName={(lobbyData?.candidateName || candidateNameState || location.state?.candidateName || "").toUpperCase()}
        candidateRollNumber={lobbyData.candidateRollNumber}
        candidateYear={lobbyData.candidateYear}
        candidateBranch={lobbyData.candidateBranch}
        candidateSection={lobbyData.candidateSection}
        onStartExam={handleStartExam}
        submitting={submitting}
        countdownSeconds={lobbyCountdown}
        formatLobbyTime={formatLobbyTime}
      />
    );
  }

  return (
    <div className="min-h-screen bg-paper text-ink flex flex-col font-sans select-none font-expert exam-no-select">
      
      {/* Network Alert Banner */}
      {!isOnline && (
        <div className="bg-danger text-white text-xs font-semibold py-2 px-6 text-center animate-pulse z-50 shrink-0">
          Network Connection Lost! Saving work locally. Do not refresh or exit this page.
        </div>
      )}

      {/* Top Header */}
      <header className="border-b border-line bg-surface px-3 sm:px-6 py-2 sm:py-3 flex items-center justify-between shrink-0 sticky top-0 z-40 shadow-sm gap-2">
        <div className="flex items-center gap-2 sm:gap-4 min-w-0">
          <VidyoraLogo
            size="sm"
            to=""
            className="flex items-center gap-1.5 sm:gap-2 shrink-0"
          />
          <div className="h-6 w-[1px] bg-line hidden sm:block"></div>
          <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
            <span className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-accent-soft/50 border border-accent/20 text-accent flex items-center justify-center text-xs font-bold shrink-0">
              👤
            </span>
            <div className="min-w-0">
              <h1 className="font-semibold text-xs leading-tight tracking-tight truncate max-w-[120px] sm:max-w-[180px]" title={examTitleState || location.state?.examTitle}>
                {examTitleState || location.state?.examTitle || "Online Exam"}
              </h1>
              <p className="text-[11px] text-ink-secondary mt-0.5 leading-none flex items-center gap-1 flex-wrap">
                <span className="font-sans font-bold text-accent truncate">
                  {(candidateNameState || location.state?.candidateName || "Candidate").toUpperCase()}
                </span>
                {(candidateRollNumberState || location.state?.candidateRollNumber) && (
                  <span className="text-emerald-600 dark:text-emerald-400 font-mono font-bold bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20 text-[10px]">
                    {candidateRollNumberState || location.state?.candidateRollNumber}
                  </span>
                )}
              </p>
            </div>
          </div>

          {/* Mobile Question Map Button */}
          {!settings.singleQuestionMode && (
            <button
              type="button"
              onClick={() => setShowMobileMap(true)}
              className="lg:hidden px-2 py-1 border border-line bg-card hover:bg-line/20 rounded-xl text-xs font-semibold font-mono text-ink flex items-center gap-1 cursor-pointer shrink-0"
              title="Open Question Map"
            >
              <span>🗺️</span>
              <span className="text-[10px] bg-accent-soft text-accent px-1.5 py-0.5 rounded-full font-bold">
                Q.{questionIndex + 1}
              </span>
            </button>
          )}

          <div className="h-6 w-[1px] bg-line hidden sm:block"></div>
          <div className="hidden sm:block">
            <ThemeToggle />
          </div>
        </div>

        {/* Exam stats and status */}
        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
          <div className="text-right hidden md:block">
            <p className="text-[10px] text-ink-secondary font-bold uppercase tracking-wider">Progress</p>
            <p className="text-xs font-mono font-semibold">Answered: {answeredCount}/{totalQuestions}</p>
          </div>

          {/* Warnings Counter */}
          {settings.enableFullScreen && (
            <div className={`px-2 sm:px-2.5 py-1 sm:py-1.5 rounded-xl border text-[11px] sm:text-xs font-mono font-semibold flex items-center gap-1 shrink-0 ${
              warnings > 0 ? "border-danger bg-danger-soft text-danger animate-bounce" : "border-line text-ink-secondary"
            }`} title="Fullscreen Violations">
              <span className="hidden sm:inline">Violations:</span>
              <span className="sm:hidden">⚠️</span>
              {warnings}/{settings.warningLimit || 3}
            </div>
          )}

          {/* Single Timer Display: Show ONLY Per-Question Timer if enablePerQuestionTimer is true, else show Global Exam Timer */}
          {!settings.enablePerQuestionTimer ? (
            <div className={`flex items-center gap-1 sm:gap-2 font-mono text-xs sm:text-sm font-bold px-2 sm:px-3 py-1 sm:py-1.5 rounded-xl border shrink-0 ${
              globalTimeLeft <= 300 ? "bg-danger-soft border-danger text-danger animate-pulse" : "bg-card border-line text-ink"
            }`} title="Total Exam Time Remaining">
              <span className="text-xs">⏱</span>
              <span>{formatTime(globalTimeLeft)}</span>
            </div>
          ) : (
            !loading && question?.timerSeconds > 0 && (!settings.singleQuestionMode || currentQuestionOpen) && (
              <Timer
                totalSeconds={question.timerSeconds}
                questionKey={question._id}
                onExpire={handleQuestionTimerExpire}
                className="shrink-0"
                compact={window.innerWidth < 640}
              />
            )
          )}

          <div className="text-xs text-ink-secondary hidden lg:block font-mono bg-card px-2.5 py-1.5 border border-line rounded-xl">
            {autoSaveStatus === "Saved" ? "Saved" : autoSaveStatus}
          </div>

          <Button onClick={() => setShowReviewModal(true)} variant="secondary" className="px-2.5 sm:px-4 py-1 sm:py-1.5 text-[11px] sm:text-xs font-semibold shrink-0">
            <span className="hidden sm:inline">Submit Exam</span>
            <span className="sm:hidden">Submit</span>
          </Button>
        </div>
      </header>

      {/* Main Workspace */}
      {settings.singleQuestionMode && !currentQuestionOpen ? (
        <main className="flex-1 overflow-y-auto p-6 md:p-8 max-w-4xl mx-auto w-full">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold tracking-tight text-ink">Exam Questions Overview</h2>
              <p className="text-xs text-ink-secondary mt-1">Select a question below to open and attempt it.</p>
            </div>
            <div className="text-xs text-ink-secondary font-mono bg-card px-3 py-1.5 border border-line rounded-xl">
              {autoSaveStatus === "Saved" ? "All answers saved" : autoSaveStatus}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4">
            {questionList.map((item, idx) => {
              const answered = isQuestionAnswered(item._id);
              const marked = isQuestionMarked(item._id);
              const visited = isQuestionVisited(idx);

              let statusText = "Not Visited";
              let statusClass = "border-line text-ink-secondary bg-surface";
              if (marked) {
                statusText = "Marked for Review";
                statusClass = "border-warning bg-warning-soft text-warning";
              } else if (answered) {
                statusText = "Answered";
                statusClass = "border-success bg-success-soft text-success";
              } else if (visited) {
                statusText = "Visited";
                statusClass = "border-line bg-card text-ink/75";
              }

              // Question timer remaining display
              let qRemainingTime = null;
              const limit = item.timerSeconds || 0;
              const rem = getRemainingSeconds(item._id, limit);
              if (settings.enablePerQuestionTimer) {
                qRemainingTime = rem <= 0 ? "Expired" : formatLobbyTime(rem);
              }

              const isExpired = settings.enablePerQuestionTimer && rem <= 0;

              return (
                <div key={item._id} className="bg-surface border border-line rounded-2xl p-5 shadow-sm hover:shadow-md transition-all flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                  <div className="flex-1">
                    <h3 className="font-semibold text-sm md:text-base text-ink">
                      {getQuestionDisplayLabel(item, idx, settings)}
                    </h3>
                    <div className="flex flex-wrap gap-2.5 mt-2">
                      <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold border ${statusClass}`}>
                        {statusText}
                      </span>
                      {settings.enablePerQuestionTimer && settings.showTimerInQuestionList !== false && (
                        <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono border ${isExpired ? "border-danger text-danger bg-danger-soft/20 animate-pulse" : "border-line text-ink-secondary"}`}>
                          ⏱ {qRemainingTime}
                        </span>
                      )}
                    </div>
                  </div>

                  <Button
                    onClick={() => {
                      setQuestionIndex(idx);
                      setCurrentQuestionOpen(true);
                    }}
                    disabled={isExpired}
                    variant={answered ? "secondary" : "primary"}
                    className="w-full sm:w-auto px-5 py-2.5 rounded-xl font-semibold shadow-sm text-xs cursor-pointer"
                  >
                    {isExpired ? "Time Expired" : answered ? "Resume Attempt" : "Attempt Question"}
                  </Button>
                </div>
              );
            })}
          </div>
        </main>
      ) : (
        <div className="flex-1 flex overflow-hidden">
          {/* Left Question Navigator */}
          {!settings.singleQuestionMode && (
            <aside className="hidden lg:flex lg:w-64 border-r border-line bg-surface flex-col shrink-0 overflow-y-auto">
              {settings.showQuestionNumbers && (
                <div className="p-4 border-b border-line">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-ink-secondary mb-3">Question Map</h2>
                  <div className="grid grid-cols-4 gap-2">
                    {questionList.map((item, idx) => {
                      const answered = isQuestionAnswered(item._id);
                      const marked = isQuestionMarked(item._id);
                      const visited = isQuestionVisited(idx);
                      const isCurrent = idx === questionIndex;

                      let btnStyles = "border border-line bg-card text-ink-secondary hover:border-accent/60";
                      if (isCurrent) {
                        btnStyles = "border-2 border-accent bg-accent-soft text-accent-deep font-bold";
                      } else if (marked) {
                        btnStyles = "bg-warning-soft border-warning text-warning font-semibold";
                      } else if (answered) {
                        btnStyles = "bg-success-soft border-success text-success font-semibold";
                      } else if (visited) {
                        btnStyles = "border border-line bg-surface text-ink/75";
                      } else {
                        btnStyles = "border border-dashed border-line opacity-50 bg-paper text-ink-secondary";
                      }

                      // Sequential Navigation Lock
                      const isLocked = settings.sequentialNavigation && idx > Math.max(...Array.from(visitedQuestions), 0) + 1;

                      return (
                        <button
                          key={item._id}
                          disabled={isLocked}
                          onClick={() => {
                            if (!settings.sequentialNavigation) {
                              handleNavigateToQuestion(idx);
                            }
                          }}
                          className={`h-10 w-10 text-xs font-mono rounded-lg transition-all flex items-center justify-center ${btnStyles} ${
                            isLocked ? "opacity-30 cursor-not-allowed" : "cursor-pointer"
                          }`}
                        >
                          {idx + 1}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Question titles in sidebar */}
              {settings.showQuestionTitles && questionList.length > 0 && (
                <div className="p-4 border-b border-line flex-1">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-ink-secondary mb-2">Details</h3>
                  <div className="flex flex-col gap-1 text-xs">
                    {questionList.map((item, idx) => {
                      const isCurrent = idx === questionIndex;
                      return (
                        <div 
                          key={item._id}
                          onClick={() => !settings.sequentialNavigation && handleNavigateToQuestion(idx)}
                          className={`p-2 rounded-lg truncate cursor-pointer transition-colors ${
                            isCurrent ? "bg-accent-soft text-accent-deep font-semibold" : "hover:bg-card text-ink-secondary"
                          }`}
                        >
                          {getQuestionDisplayLabel(item, idx, settings)}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Status Legend */}
              <div className="p-4 bg-card/40 mt-auto border-t border-line text-[10px] flex flex-col gap-2">
                <span className="font-bold text-ink-secondary uppercase tracking-wider mb-1">Legend</span>
                <div className="flex items-center gap-2"><span className="w-3 h-3 rounded bg-accent-soft border border-accent"></span><span>Current</span></div>
                <div className="flex items-center gap-2"><span className="w-3 h-3 rounded bg-success-soft border border-success"></span><span>Answered</span></div>
                <div className="flex items-center gap-2"><span className="w-3 h-3 rounded bg-warning-soft border border-warning"></span><span>Marked for Review</span></div>
                <div className="flex items-center gap-2"><span className="w-3 h-3 rounded bg-surface border border-line"></span><span>Visited</span></div>
                <div className="flex items-center gap-2"><span className="w-3 h-3 rounded bg-paper border border-dashed border-line opacity-50"></span><span>Not Visited</span></div>
              </div>
            </aside>
          )}

        {/* Content Area */}
        <main className="flex-1 flex flex-col overflow-hidden bg-paper relative">
          {questionLoading && (
            <div className="absolute inset-0 z-30 bg-paper/70 backdrop-blur-[1px] flex items-center justify-center">
              <LightningLoader fullScreen={false} text="LOADING QUESTION..." size="sm" />
            </div>
          )}
          
          {/* Question Meta Header */}
          <div className="bg-surface border-b border-line px-6 py-4 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-3">
              {settings.singleQuestionMode && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    submitAnswerDraft(false);
                    setCurrentQuestionOpen(false);
                  }}
                  className="px-3 py-1.5 text-xs font-semibold mr-2 cursor-pointer flex items-center gap-1"
                >
                  <span>←</span> Back to List
                </Button>
              )}
              <span className="text-xs font-bold font-mono bg-card px-2.5 py-1 border border-line rounded-lg text-ink-secondary">
                Q.{questionIndex + 1}
              </span>
              <h2 className="font-display font-semibold text-base">
                {settings.showQuestionTitles ? question.title : `Question ${questionIndex + 1}`}
              </h2>
              <span className="text-xs font-medium bg-accent-soft text-accent px-2 py-0.5 rounded-full capitalize">
                {question.type === "mcq" ? "Multiple Choice" : "Coding Challenge"}
              </span>
            </div>

            <div className="flex items-center gap-3 text-xs font-mono">
              {settings.showDifficulty && question.difficulty && (
                <span className="text-ink-secondary">Difficulty: <span className="font-semibold text-accent">{question.difficulty}</span></span>
              )}
              {settings.showTopic && question.topic && (
                <span className="text-ink-secondary">Topic: <span className="font-semibold text-accent">{question.topic}</span></span>
              )}
              {settings.showMarks && (
                <span className="text-success font-semibold">[{question.totalPoints} Marks]</span>
              )}
            </div>
          </div>

          {submitError && (
            <div className="mx-6 mt-4 p-3 bg-danger-soft border border-danger text-danger text-sm rounded-xl font-medium flex items-center justify-between">
              <span>Error: {submitError}</span>
              <button onClick={() => setSubmitError("")} className="text-xs underline cursor-pointer">dismiss</button>
            </div>
          )}

          {/* Interactive Panels */}
          {question.type === "mcq" ? (
            // MCQ View
            <div className="flex-1 overflow-y-auto px-6 py-8 max-w-3xl mx-auto w-full flex flex-col justify-between">
              <div>
                {isQuestionTimeExpired && (
                  <div className="mb-6 p-4 bg-danger/10 border border-danger/25 text-danger text-sm font-semibold rounded-xl flex items-center gap-2.5">
                    <span>⚠️</span>
                    <span>Time limit for this question has expired. You can no longer edit this response.</span>
                  </div>
                )}
                <div className="prose prose-invert max-w-none text-base text-ink mb-8 whitespace-pre-wrap leading-relaxed">
                  {question.statement}
                </div>

                <div className="flex flex-col gap-3">
                  {question.options.map((opt, idx) => {
                    const targetOptionIndex = opt.originalIndex ?? idx;
                    const isSelected = selectedOption === targetOptionIndex;
                    return (
                      <button
                        key={idx}
                        disabled={isQuestionTimeExpired}
                        onClick={() => {
                          dirtyQuestionRef.current = true;
                          setSelectedOption(targetOptionIndex);
                          scheduleLocalBackup(code, targetOptionIndex, language);
                        }}
                        className={`text-left px-5 py-4 rounded-xl border transition-all flex items-center gap-4 ${
                          isQuestionTimeExpired 
                            ? "opacity-60 border-line bg-surface cursor-not-allowed" 
                            : "cursor-pointer hover:-translate-y-0.5"
                        } ${
                          isSelected
                            ? "border-accent bg-accent-soft/40 text-accent font-semibold shadow-sm"
                            : "border-line bg-surface hover:border-accent/40"
                        }`}
                      >
                        <span className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 font-mono text-[10px] ${
                          isSelected ? "border-accent bg-accent text-white" : "border-line"
                        }`}>
                          {String.fromCharCode(65 + idx)}
                        </span>
                        <span className="text-sm">{opt.text}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Bottom Nav Buttons */}
              <div className="flex items-center justify-between border-t border-line pt-6 mt-8">
                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => {
                      if (markedQuestions.has(question._id)) {
                        setMarkedQuestions((prev) => {
                          const next = new Set(prev);
                          next.delete(question._id);
                          return next;
                        });
                      } else {
                        setMarkedQuestions((prev) => {
                          const next = new Set(prev);
                          next.add(question._id);
                          return next;
                        });
                      }
                    }}
                    className="px-4 text-xs"
                  >
                    {markedQuestions.has(question._id) ? "Unmark Review" : "Mark for Review"}
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      dirtyQuestionRef.current = true;
                      setSelectedOption(null);
                      scheduleLocalBackup(code, null, language);
                    }}
                    disabled={selectedOption === null || isQuestionTimeExpired}
                    className="px-4 text-xs"
                  >
                    Clear Response
                  </Button>
                </div>
                <div className="flex gap-2">
                  {settings.singleQuestionMode ? (
                    <Button
                      onClick={() => {
                        submitAnswerDraft(false);
                        setCurrentQuestionOpen(false);
                      }}
                      disabled={submitting}
                      className="px-5 text-xs cursor-pointer font-semibold shadow-sm"
                    >
                      {submitting ? "Saving..." : "Save & Back to List"}
                    </Button>
                  ) : (
                    <>
                      {settings.allowPreviousQuestion && questionIndex > 0 && (
                        <Button variant="secondary" onClick={handlePrevQuestion} className="px-4 text-xs">
                          Previous
                        </Button>
                      )}
                      {isQuestionTimeExpired ? (
                        <Button onClick={handleNextQuestion} className="px-5 text-xs">
                          {questionIndex + 1 === totalQuestions ? "Review Exam" : "Next Question"}
                        </Button>
                      ) : (
                        <Button onClick={() => submitAnswerDraft(true)} disabled={submitting} className="px-5 text-xs">
                          {submitting ? "Saving..." : questionIndex + 1 === totalQuestions ? "Submit & Review" : "Save & Next"}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          ) : (
            // Coding View Layout
            <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
              
              {/* Mobile View Mode Tabs */}
              <div className="lg:hidden flex items-center justify-between border-b border-line bg-surface px-2 sm:px-3 py-1.5 gap-1.5 shrink-0 overflow-x-auto">
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setMobileCodingTab("problem")}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                      mobileCodingTab === "problem"
                        ? "bg-accent text-white shadow-sm"
                        : "text-ink-secondary hover:text-ink hover:bg-card"
                    }`}
                  >
                    📋 Problem
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileCodingTab("editor")}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                      mobileCodingTab === "editor"
                        ? "bg-accent text-white shadow-sm"
                        : "text-ink-secondary hover:text-ink hover:bg-card"
                    }`}
                  >
                    💻 Code
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileCodingTab("console")}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                      mobileCodingTab === "console"
                        ? "bg-accent text-white shadow-sm"
                        : "text-ink-secondary hover:text-ink hover:bg-card"
                    }`}
                  >
                    🧪 Console
                  </button>
                </div>

                {/* Persistent Mobile Timer in Tab Bar */}
                <div className="flex items-center gap-1.5 shrink-0 ml-auto font-mono text-xs">
                  {!settings.enablePerQuestionTimer ? (
                    <div className={`flex items-center gap-1 font-bold px-2 py-1 rounded-lg border ${
                      globalTimeLeft <= 300 ? "bg-danger-soft border-danger text-danger animate-pulse" : "bg-card border-line text-ink"
                    }`} title="Exam Time Remaining">
                      <span className="text-[10px]">⏱</span>
                      <span>{formatTime(globalTimeLeft)}</span>
                    </div>
                  ) : (
                    !loading && question?.timerSeconds > 0 && (!settings.singleQuestionMode || currentQuestionOpen) && (
                      <Timer
                        totalSeconds={question.timerSeconds}
                        questionKey={question._id}
                        onExpire={handleQuestionTimerExpire}
                        compact
                      />
                    )
                  )}
                </div>
              </div>

              {/* Left Column: Problem details */}
              <div className={`w-full lg:w-1/2 border-r border-line bg-surface flex flex-col overflow-y-auto p-6 ${
                mobileCodingTab === "problem" ? "flex" : "hidden lg:flex"
              }`}>
                {isQuestionTimeExpired && (
                  <div className="mb-4 p-3 bg-danger/10 border border-danger/25 text-danger text-xs font-semibold rounded-xl flex items-center gap-2">
                    <span>⚠️</span>
                    <span>Time limit for this question has expired. Editing is disabled.</span>
                  </div>
                )}
                <div className="prose prose-invert max-w-none text-sm text-ink mb-6 whitespace-pre-wrap leading-relaxed">
                  {question.statement}
                </div>

                {/* Sample Case Block */}
                {settings.showSampleTestCases && question.sampleTestCases?.length > 0 && (
                  <div className="mt-4 flex flex-col gap-4">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-ink-secondary">Sample Test Cases</h3>
                    {question.sampleTestCases.map((tc, idx) => (
                      <div key={idx} className="bg-card border border-line rounded-xl p-4 text-xs font-mono">
                        <div className="flex items-center justify-between border-b border-line pb-2 mb-2 text-[10px] uppercase text-ink-secondary">
                          <span>Sample Case {idx + 1}</span>
                          {(settings.showTestCaseMarks !== false && settings.showMarks !== false) && (
                            <span className="text-success font-semibold">{tc.points} pts</span>
                          )}
                        </div>
                        <p className="text-ink-secondary mb-1">Input:</p>
                        <pre className="bg-paper border border-line p-2 rounded-lg whitespace-pre-wrap mb-3 text-ink/90">{tc.input || "(none)"}</pre>
                        <p className="text-ink-secondary mb-1">Expected Output:</p>
                        <pre className="bg-paper border border-line p-2 rounded-lg whitespace-pre-wrap text-ink/90">{tc.expectedOutput}</pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Right Column: Code Editor & Console */}
              <div className={`w-full lg:w-1/2 flex flex-col overflow-hidden bg-card ${
                mobileCodingTab !== "problem" ? "flex" : "hidden lg:flex"
              }`}>
                
                {/* Editor Header Toolbar */}
                <div className="flex items-center justify-between px-4 py-2 border-b border-line bg-surface shrink-0 flex-wrap gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <select
                      value={language}
                      onChange={(e) => {
                        const newLang = e.target.value;
                        if (newLang === language) return;
                        const langMap = codeByQuestionLangRef.current.get(question._id) || {};
                        langMap[language] = code;
                        const nextCode =
                          langMap[newLang] !== undefined
                            ? langMap[newLang]
                            : getDefaultStarterCode(question, newLang);
                        langMap[newLang] = nextCode;
                        codeByQuestionLangRef.current.set(question._id, langMap);

                        dirtyQuestionRef.current = true;
                        setLanguage(newLang);
                        setCode(nextCode);
                        scheduleLocalBackup(nextCode, null, newLang);
                      }}
                      className="text-xs border border-line rounded-lg px-2.5 py-1.5 bg-card text-ink font-semibold"
                    >
                      {question.allowedLanguages.map((lang) => (
                        <option key={lang} value={lang}>
                          {lang.toUpperCase()}
                        </option>
                      ))}
                    </select>

                    {getVirtualFileName(language) && (
                      <span
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-accent-soft border border-accent/25 text-accent font-mono text-xs font-semibold"
                        title="Source filename"
                      >
                        <span>📄</span>
                        <span>{getVirtualFileName(language)}</span>
                      </span>
                    )}

                    <div className="flex items-center gap-1 bg-card border border-line rounded-lg p-0.5">
                      <button
                        type="button"
                        onClick={() => setEditorFontSize((prev) => Math.max(10, prev - 1))}
                        className="w-6 h-6 flex items-center justify-center text-xs font-bold text-ink-secondary hover:text-ink hover:bg-line/20 rounded cursor-pointer"
                        title="Zoom Out"
                      >
                        A-
                      </button>
                      <span className="text-[10px] text-ink font-mono font-bold px-1 select-none">{editorFontSize}px</span>
                      <button
                        type="button"
                        onClick={() => setEditorFontSize((prev) => Math.min(30, prev + 1))}
                        className="w-6 h-6 flex items-center justify-center text-xs font-bold text-ink-secondary hover:text-ink hover:bg-line/20 rounded cursor-pointer"
                        title="Zoom In"
                      >
                        A+
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={isQuestionTimeExpired}
                      onClick={() => setShowResetCodeModal(true)}
                      className="px-2.5 py-1 border border-line text-xs font-semibold rounded-lg text-ink-secondary hover:text-ink hover:bg-card cursor-pointer disabled:opacity-50"
                      title="Reset code to starter template"
                    >
                      ↺ Reset Code
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        if (markedQuestions.has(question._id)) {
                          setMarkedQuestions((prev) => {
                            const next = new Set(prev);
                            next.delete(question._id);
                            return next;
                          });
                        } else {
                          setMarkedQuestions((prev) => {
                            const next = new Set(prev);
                            next.add(question._id);
                            return next;
                          });
                        }
                      }}
                      className="px-3 py-1.5 border border-line text-xs font-semibold rounded-lg text-ink-secondary hover:text-ink hover:bg-card hidden sm:block cursor-pointer"
                      title="Mark question for review"
                    >
                      {markedQuestions.has(question._id) ? "★ Marked" : "☆ Mark for Review"}
                    </button>
                    <button
                      onClick={toggleEditorFullscreen}
                      className="px-3 py-1.5 border border-line text-xs font-semibold rounded-lg text-ink-secondary hover:text-ink hover:bg-card hidden sm:block cursor-pointer"
                    >
                      {editorFullscreen ? "Exit Fullscreen" : "⛶ Fullscreen Editor"}
                    </button>
                  </div>
                </div>

                {/* Monaco Editor Area */}
                <div className={`flex-1 relative min-h-[220px] ${
                  mobileCodingTab === "console" ? "hidden lg:block" : "block"
                } ${editorFullscreen ? "fixed inset-0 z-50 bg-paper flex flex-col" : ""}`}>
                  {editorFullscreen && (
                    <div className="flex justify-between items-center px-3 sm:px-4 py-2 border-b border-line bg-surface gap-2 flex-wrap">
                      <span className="text-xs font-mono font-semibold">
                        {settings.enableFullScreen ? "Code Editor" : "Monaco Editor"} [Fullscreen] -{" "}
                        {getVirtualFileName(language) || language.toUpperCase()}
                      </span>
                      <div className="flex items-center gap-2">
                        {/* Timer Display in Fullscreen Mode */}
                        {!settings.enablePerQuestionTimer ? (
                          <div className={`flex items-center gap-1 font-mono text-xs font-bold px-2 py-1 rounded-lg border ${
                            globalTimeLeft <= 300 ? "bg-danger-soft border-danger text-danger animate-pulse" : "bg-card border-line text-ink"
                          }`} title="Exam Time Remaining">
                            <span className="text-[10px]">⏱</span>
                            <span>{formatTime(globalTimeLeft)}</span>
                          </div>
                        ) : (
                          !loading && question?.timerSeconds > 0 && (!settings.singleQuestionMode || currentQuestionOpen) && (
                            <Timer
                              totalSeconds={question.timerSeconds}
                              questionKey={question._id}
                              onExpire={handleQuestionTimerExpire}
                              compact
                            />
                          )
                        )}
                        <Button variant="secondary" onClick={toggleEditorFullscreen} className="px-3 py-1 text-xs">Exit Fullscreen</Button>
                      </div>
                    </div>
                  )}

                  <Editor
                    height="100%"
                    language={MONACO_LANG_MAP[normalizeEditorLang(language)] || "plaintext"}
                    value={code}
                    onChange={(val) => {
                      const nextCode = val ?? "";
                      const langMap = codeByQuestionLangRef.current.get(question._id) || {};
                      langMap[language] = nextCode;
                      codeByQuestionLangRef.current.set(question._id, langMap);

                      dirtyQuestionRef.current = true;
                      setCode(nextCode);
                      scheduleLocalBackup(nextCode, null, language);
                    }}
                    onMount={handleEditorMount}
                    theme={editorTheme}
                    options={{
                      fontSize: editorFontSize,
                      minimap: { enabled: false },
                      scrollBeyondLastLine: false,
                      wordWrap: "on",
                      automaticLayout: true,
                      readOnly: isQuestionTimeExpired,
                      fixedOverflowWidgets: true,
                    }}
                  />
                </div>

                {/* Console Panel (Outputs & Controls) */}
                <div className={`border-t border-line bg-surface shrink-0 flex flex-col transition-all ${
                  mobileCodingTab === "console" ? "flex-1" : "h-64"
                }`}>
                  {/* Console Header Bar */}
                  <div className="flex items-center justify-between px-4 py-2 border-b border-line bg-card shrink-0 gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConsoleTab("testcases")}
                        className={`text-xs font-semibold px-3 py-1 rounded-lg transition-colors ${
                          consoleTab === "testcases"
                            ? "bg-accent-soft text-accent border border-accent/20"
                            : "text-ink-secondary hover:text-ink"
                        }`}
                      >
                        Sample Cases
                      </button>
                      <button
                        type="button"
                        onClick={() => setConsoleTab("output")}
                        className={`text-xs font-semibold px-3 py-1 rounded-lg transition-colors flex items-center gap-1.5 ${
                          consoleTab === "output"
                            ? "bg-accent-soft text-accent border border-accent/20"
                            : "text-ink-secondary hover:text-ink"
                        }`}
                      >
                        <span>Execution Output</span>
                        {runResults && (
                          <span className={`w-2 h-2 rounded-full ${
                            runResults.every((r) => r.passed) ? "bg-success" : "bg-danger"
                          }`} />
                        )}
                      </button>
                    </div>

                    <div className="flex items-center gap-3">
                      <div className="flex gap-2 py-1">
                        {settings.allowRunCode && (
                          <button
                            type="button"
                            onClick={handleRunCode}
                            disabled={running || isQuestionTimeExpired}
                            className="px-4 py-1.5 rounded-xl text-xs font-extrabold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-2 border-emerald-500/60 dark:border-emerald-400/70 hover:bg-emerald-500/25 hover:scale-105 active:scale-95 shadow-md shadow-emerald-500/15 hover:shadow-emerald-500/30 transition-all duration-150 cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                          >
                            <span>▶</span>
                            <span>{running ? "Compiling..." : "Run Code"}</span>
                          </button>
                        )}
                        {settings.singleQuestionMode ? (
                          <Button
                            onClick={() => {
                              submitAnswerDraft(false);
                              setCurrentQuestionOpen(false);
                            }}
                            disabled={submitting}
                            className="px-3 py-1 text-xs cursor-pointer font-semibold"
                          >
                            {submitting ? "Saving..." : "Save & Back to List"}
                          </Button>
                        ) : (
                          <>
                            {isQuestionTimeExpired ? (
                              <Button onClick={handleNextQuestion} className="px-3 py-1 text-xs">
                                {questionIndex + 1 === totalQuestions ? "Review Exam" : "Next Question"}
                              </Button>
                            ) : (
                              <Button onClick={() => submitAnswerDraft(true)} disabled={submitting} className="px-3 py-1 text-xs">
                                {submitting ? "Saving..." : questionIndex + 1 === totalQuestions ? "Submit & Review" : "Save & Next"}
                              </Button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Console Tab Content */}
                  <div className="flex-1 overflow-y-auto p-4 font-mono text-xs text-ink/80">
                    {consoleTab === "testcases" ? (
                      <div className="flex flex-col gap-3">
                        <div>
                          <p className="text-ink-secondary text-[10px] uppercase font-bold mb-2">Sample Evaluation Test Cases:</p>
                          {question.sampleTestCases?.map((tc, idx) => (
                            <div key={idx} className="border-l-2 border-accent pl-3 py-1.5 mb-2 bg-surface/45 rounded-r-lg">
                              <span className="font-semibold text-accent text-[10px]">Test Case {idx + 1}:</span>
                              <p className="truncate text-ink-secondary">In: {tc.input || "(empty)"} ➜ Out: {tc.expectedOutput}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      // Run outcomes output console
                      <div className="flex flex-col h-full">
                        {running ? (
                          <div className="flex flex-col items-center justify-center py-8">
                            <LightningLoader fullScreen={false} text="RUNNING CODE AGAINST COMPILER..." size="sm" />
                          </div>
                        ) : runResults ? (
                          runResults.length === 0 ? (
                            <p className="text-ink-secondary/80 text-center py-10 font-bold uppercase tracking-wider text-[10px]">No test cases run.</p>
                          ) : runResults[0].error ? (
                            // Service down or offline error
                            <div className="p-4 bg-danger-soft/10 border border-danger/30 rounded-xl text-danger flex flex-col gap-2">
                              <div className="flex items-center gap-2 font-bold text-sm">
                                <span>⚠️</span>
                                <span>Execution Service Unavailable</span>
                              </div>
                              <p className="text-xs text-ink/80 leading-relaxed font-sans">
                                {runResults[0].error}
                              </p>
                              <p className="text-[10px] text-ink-secondary/80 font-mono">
                                Check that the self-hosted Judge0 CE containers are running on Docker port 2358.
                              </p>
                            </div>
                          ) : (
                            <div className="flex flex-col md:flex-row gap-4 h-full min-h-[160px]">
                              {/* Test Case Tabs Side Panel */}
                              <div className="flex flex-row md:flex-col gap-1 overflow-x-auto md:overflow-y-auto shrink-0 md:w-36 border-b md:border-b-0 md:border-r border-line pb-2 md:pb-0 md:pr-2">
                                {runResults.map((r, idx) => {
                                  const label = `Case ${idx + 1}`;
                                  const isSelected = selectedTestCaseIdx === idx;
                                  return (
                                    <button
                                      key={idx}
                                      onClick={() => setSelectedTestCaseIdx(idx)}
                                      className={`px-3 py-1.5 rounded-lg text-left text-xs font-semibold font-mono transition-all duration-150 whitespace-nowrap cursor-pointer flex items-center justify-between gap-2 ${
                                        isSelected
                                          ? "bg-accent/20 text-accent border border-accent/40"
                                          : "text-ink-secondary hover:bg-line/25 hover:text-ink border border-transparent"
                                      }`}
                                    >
                                      <span>{label}</span>
                                      <span className={r.passed ? "text-success font-bold" : "text-danger font-bold"}>
                                        {r.passed ? "✓" : "✗"}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>

                              {/* Selected Test Case Details Panel */}
                              {runResults[selectedTestCaseIdx] && (() => {
                                const r = runResults[selectedTestCaseIdx];
                                const statusColor = r.passed ? "text-success bg-success-soft/20 border-success/30" : "text-danger bg-danger-soft/20 border-danger/30";
                                const statusText = r.status?.description || (r.passed ? "Accepted" : "Failed");
                                
                                return (
                                  <div className="flex-1 flex flex-col gap-3 overflow-y-auto pr-1">
                                    {/* Status & Execution Details Header */}
                                    <div className="flex flex-wrap items-center justify-between gap-2 bg-card p-3 rounded-lg border border-line">
                                      <div className="flex items-center gap-2">
                                        <span className="text-[10px] text-ink-secondary uppercase font-bold">Status:</span>
                                        <span className={`px-2 py-0.5 rounded text-[11px] font-bold border ${statusColor}`}>
                                          {statusText}
                                        </span>
                                      </div>
                                      
                                      <div className="flex items-center gap-4 text-[11px] text-ink-secondary font-mono">
                                        {r.time !== undefined && (
                                          <div>
                                            <span className="text-ink-secondary">Time:</span> <span className="text-ink font-semibold">{Math.round(r.time * 1000)} ms</span>
                                          </div>
                                        )}
                                        {r.memory !== undefined && (
                                          <div>
                                            <span className="text-ink-secondary">Memory:</span> <span className="text-ink font-semibold">{(r.memory / 1024).toFixed(2)} MB</span>
                                          </div>
                                        )}
                                        {r.exit_code !== undefined && r.exit_code !== null && (
                                          <div>
                                            <span className="text-ink-secondary">Exit Code:</span> <span className="text-ink font-semibold">{r.exit_code}</span>
                                          </div>
                                        )}
                                      </div>
                                    </div>

                                    {/* Compile Errors */}
                                    {r.compileOutput && (
                                      <div className="flex flex-col gap-1">
                                        <span className="text-[10px] uppercase font-bold text-danger">Compiler Errors:</span>
                                        <pre className="text-red-400 bg-red-950/20 p-3 rounded-lg border border-red-900/30 overflow-x-auto whitespace-pre-wrap font-mono text-xs">
                                          {r.compileOutput}
                                        </pre>
                                      </div>
                                    )}

                                    {/* Runtime Errors */}
                                    {r.stderr && (
                                      <div className="flex flex-col gap-1">
                                        <span className="text-[10px] uppercase font-bold text-danger">Runtime Errors:</span>
                                        <pre className="text-red-400 bg-red-950/20 p-3 rounded-lg border border-red-900/30 overflow-x-auto whitespace-pre-wrap font-mono text-xs">
                                          {r.stderr}
                                        </pre>
                                      </div>
                                    )}

                                    {/* Test Case Inputs / Outputs */}
                                    {!r.compileOutput && (
                                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                        {/* Input */}
                                        {r.input !== undefined && (
                                          <div className="flex flex-col gap-1">
                                            <span className="text-[10px] uppercase font-bold text-ink-secondary">Stdin:</span>
                                            <pre className="bg-surface p-2.5 rounded-lg border border-line font-mono text-xs text-ink/85 overflow-x-auto min-h-[40px] max-h-[120px]">
                                              {r.input || "(empty)"}
                                            </pre>
                                          </div>
                                        )}

                                        {/* Expected Output */}
                                        {r.expectedOutput !== undefined && (
                                          <div className="flex flex-col gap-1">
                                            <span className="text-[10px] uppercase font-bold text-ink-secondary">Expected Output:</span>
                                            <pre className="bg-surface p-2.5 rounded-lg border border-line font-mono text-xs text-ink/85 overflow-x-auto min-h-[40px] max-h-[120px]">
                                              {r.expectedOutput}
                                            </pre>
                                          </div>
                                        )}
                                      </div>
                                    )}

                                    {/* Your Output */}
                                    {!r.compileOutput && r.stdout !== undefined && (
                                      <div className="flex flex-col gap-1">
                                        <span className="text-[10px] uppercase font-bold text-ink-secondary">Your Output:</span>
                                        <pre className="bg-surface p-3 rounded-lg border border-line font-mono text-xs text-ink/85 overflow-x-auto min-h-[50px] max-h-[200px] whitespace-pre-wrap">
                                          {r.stdout || "(empty stdout)"}
                                        </pre>
                                      </div>
                                    )}
                                  </div>
                                );
                              })()}
                            </div>
                          )
                        ) : (
                          <p className="text-gray-500 text-center py-10 font-bold uppercase tracking-wider text-[10px]">No code execution results run yet.</p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
      )}

      {/* Security alert toast — auto-dismisses, no acknowledgment required */}
      {securityModalMsg && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 max-w-lg w-full mx-4 animate-in slide-in-from-top duration-300">
          <div className="bg-surface border border-danger/40 rounded-xl px-5 py-4 shadow-xl flex items-start gap-3">
            <span className="text-danger shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
            </span>
            <div className="flex-1">
              <p className="text-sm font-semibold text-ink mb-0.5">Security Notice</p>
              <p className="text-xs text-ink-secondary leading-relaxed">{securityModalMsg}</p>
            </div>
            <button
              type="button"
              onClick={() => setSecurityModalMsg("")}
              className="text-ink-secondary hover:text-ink text-xs cursor-pointer shrink-0"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Fullscreen Recovery Alert Modal */}
      {showFullscreenWarning && settings.enableFullScreen && (
        <div className="fixed inset-0 z-50 bg-black/95 flex items-center justify-center p-6 text-center select-none">
          <div className="max-w-md w-full bg-surface border border-line rounded-2xl p-8 shadow-2xl">
            <h3 className="text-xl font-bold text-danger mb-3">Fullscreen Mode Deactivated</h3>
            <p className="text-sm text-ink-secondary leading-relaxed mb-6">
              This exam has strict anti-cheating configurations. You are required to stay in fullscreen mode for the entire duration of this assessment. Exiting fullscreen mode triggers a security alert event logged on the organizer's panel.
            </p>
            <Button onClick={requestFullscreenMode} className="w-full py-3 font-bold">
              Return to Full Screen & Resume
            </Button>
          </div>
        </div>
      )}

      {/* Review & Submit Final Exam Modal */}
      {showReviewModal && (
        <div className="fixed inset-0 z-50 bg-[#000000bd] backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-surface border border-line rounded-2xl p-6 shadow-2xl">
            <h3 className="text-lg font-bold text-ink mb-4">Final Submission Summary Review</h3>
            
            <div className="grid grid-cols-2 gap-3 mb-6 font-mono text-xs">
              <div className="p-3 bg-card border border-line rounded-xl">
                <span className="text-ink-secondary block">Total Questions</span>
                <span className="text-lg font-bold text-ink">{totalQuestions}</span>
              </div>
              <div className="p-3 bg-success-soft/20 border border-success/30 rounded-xl text-success">
                <span className="block">Answered Questions</span>
                <span className="text-lg font-bold">{answeredCount}</span>
              </div>
              <div className="p-3 bg-warning-soft/20 border border-warning/30 rounded-xl text-warning">
                <span className="block">Marked For Review</span>
                <span className="text-lg font-bold">{markedQuestions.size}</span>
              </div>
              <div className="p-3 bg-card border border-line rounded-xl">
                <span className="text-ink-secondary block">Remaining Unvisited</span>
                <span className="text-lg font-bold text-ink">{remainingCount}</span>
              </div>
            </div>

            {warnings > 0 && (
              <div className="mb-6 p-3 bg-danger-soft/20 border border-danger/30 rounded-xl text-danger text-xs flex items-center gap-2">
                <span>Note: You have accumulated {warnings} violations during this test. Exceeding limits will auto-submit.</span>
              </div>
            )}

            <p className="text-sm text-ink-secondary leading-relaxed mb-6">
              Are you sure you want to submit your final exam answers? Once submitted, your scores will be locked and compiled, and you will not be able to modify any responses or coding blocks.
            </p>

            {submitError && (
              <p className="text-sm font-semibold text-danger mb-4">Submission Error: {submitError}</p>
            )}

            <div className="flex gap-3">
              <Button
                variant="secondary"
                onClick={() => setShowReviewModal(false)}
                className="flex-1 py-2.5 font-bold"
              >
                Back to Exam
              </Button>
              <Button
                onClick={finishExam}
                className="flex-1 py-2.5 font-bold"
              >
                Submit Final Exam
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Question Map Modal Drawer */}
      {showMobileMap && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 lg:hidden">
          <div className="w-full max-w-sm bg-surface border border-line rounded-2xl p-5 max-h-[85vh] flex flex-col shadow-2xl">
            <div className="flex items-center justify-between border-b border-line pb-3 mb-4">
              <h3 className="font-bold text-sm text-ink">Question Navigation Map</h3>
              <button
                type="button"
                onClick={() => setShowMobileMap(false)}
                className="text-ink-secondary hover:text-ink text-lg leading-none px-2"
              >
                ✕
              </button>
            </div>
            
            <div className="flex-1 overflow-y-auto">
              <div className="grid grid-cols-4 gap-2 mb-4">
                {questionList.map((item, idx) => {
                  const answered = isQuestionAnswered(item._id);
                  const marked = isQuestionMarked(item._id);
                  const visited = isQuestionVisited(idx);
                  const isCurrent = idx === questionIndex;

                  let btnStyles = "border-2 border-slate-400/40 bg-slate-500/10 text-slate-700 dark:text-slate-200 font-medium";
                  if (isCurrent) {
                    btnStyles = "border-2 border-accent-deep bg-accent text-white font-black shadow-md shadow-accent/30 ring-2 ring-accent/30";
                  } else if (marked) {
                    btnStyles = "bg-amber-500/20 border-2 border-amber-500/60 text-amber-600 dark:text-amber-400 font-bold shadow-sm";
                  } else if (answered) {
                    btnStyles = "bg-emerald-500/20 border-2 border-emerald-500/60 text-emerald-600 dark:text-emerald-400 font-bold shadow-sm";
                  } else if (visited) {
                    btnStyles = "bg-sky-500/15 border-2 border-sky-500/50 text-sky-600 dark:text-sky-300 font-bold shadow-sm";
                  }

                  const isLocked = settings.sequentialNavigation && idx > Math.max(...Array.from(visitedQuestions), 0) + 1;

                  return (
                    <button
                      key={item._id}
                      disabled={isLocked}
                      onClick={() => {
                        if (!settings.sequentialNavigation) {
                          handleNavigateToQuestion(idx);
                          setShowMobileMap(false);
                        }
                      }}
                      className={`h-11 w-11 text-xs font-mono rounded-xl flex items-center justify-center ${btnStyles} ${
                        isLocked ? "opacity-30 cursor-not-allowed" : "cursor-pointer"
                      }`}
                    >
                      {idx + 1}
                    </button>
                  );
                })}
              </div>

              {/* Status Legend */}
              <div className="p-3 bg-card rounded-xl border border-line text-xs flex flex-col gap-2.5 shadow-sm">
                <span className="font-bold text-ink-secondary uppercase tracking-wider text-[10px] border-b border-line pb-1">Status Legend</span>
                <div className="flex items-center gap-2 text-ink text-[11px]">
                  <span className="w-3.5 h-3.5 rounded bg-accent border border-accent shrink-0"></span>
                  <span className="font-semibold text-accent">Current Question</span>
                </div>
                <div className="flex items-center gap-2 text-ink text-[11px]">
                  <span className="w-3.5 h-3.5 rounded bg-emerald-500/30 border-2 border-emerald-500 shrink-0"></span>
                  <span className="font-semibold text-emerald-600 dark:text-emerald-400">Answered</span>
                </div>
                <div className="flex items-center gap-2 text-ink text-[11px]">
                  <span className="w-3.5 h-3.5 rounded bg-amber-500/30 border-2 border-amber-500 shrink-0"></span>
                  <span className="font-semibold text-amber-600 dark:text-amber-400">Marked for Review</span>
                </div>
                <div className="flex items-center gap-2 text-ink text-[11px]">
                  <span className="w-3.5 h-3.5 rounded bg-sky-500/30 border-2 border-sky-500 shrink-0"></span>
                  <span className="font-semibold text-sky-600 dark:text-sky-300">Visited (Unanswered)</span>
                </div>
                <div className="flex items-center gap-2 text-ink text-[11px]">
                  <span className="w-3.5 h-3.5 rounded bg-slate-500/20 border-2 border-slate-400 shrink-0"></span>
                  <span className="font-semibold text-slate-700 dark:text-slate-200">Not Visited</span>
                </div>
              </div>
            </div>

            <Button
              variant="secondary"
              onClick={() => setShowMobileMap(false)}
              className="w-full mt-4 py-2 text-xs font-bold"
            >
              Close Navigator
            </Button>
          </div>
        </div>
      )}

      {/* Reset Code Confirmation Modal */}
      {showResetCodeModal && question && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-surface border border-line rounded-2xl p-6 shadow-2xl">
            <h3 className="text-base font-bold text-ink mb-2">Reset Code?</h3>
            <p className="text-sm text-ink-secondary leading-relaxed mb-6">
              Resetting will replace your current{" "}
              <span className="font-mono font-semibold text-ink">
                {getVirtualFileName(language) || language.toUpperCase()}
              </span>{" "}
              code for this question with the default starter template.
            </p>
            <div className="flex gap-3 justify-end">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setShowResetCodeModal(false)}
                className="px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="danger"
                onClick={() => {
                  const resetTemplate = getDefaultStarterCode(question, language);
                  const langMap = codeByQuestionLangRef.current.get(question._id) || {};
                  langMap[language] = resetTemplate;
                  codeByQuestionLangRef.current.set(question._id, langMap);

                  dirtyQuestionRef.current = true;
                  setCode(resetTemplate);
                  saveLocalBackup(resetTemplate, null, language);
                  setShowResetCodeModal(false);
                }}
                className="px-4 py-2 text-xs font-bold"
              >
                Confirm Reset
              </Button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
