import React, { useState, useEffect, useMemo } from 'react';
import { Play, Pause, Square, History, Clock, Tag, BookOpen, Trash2, Monitor, Settings, Plus, Volume2, VolumeX, Bell, BarChart2, Calendar, X, AlertTriangle } from 'lucide-react';
import { initializeApp } from "firebase/app";
import { getAuth, signInAnonymously, onAuthStateChanged, signInWithCustomToken } from "firebase/auth";
import { getFirestore, collection, addDoc, query, orderBy, onSnapshot, deleteDoc, doc, serverTimestamp } from "firebase/firestore";

// --- Firebase Init Logic ---
let auth;
let db;
let firebaseInitError = null;

try {
  let config;
  
  // 1. Canvasプレビュー環境かどうかをチェック
  if (typeof __firebase_config !== 'undefined') {
    config = JSON.parse(__firebase_config);
  } else {
    // 2. StackBlitzなどの外部環境用
    // ▼▼▼【重要】StackBlitzで動かす場合はここをご自身のFirebase設定に書き換えてください ▼▼▼
    config = {
      apiKey: "AIzaSyB0QPCM8RrSwjUD3ffS5E0egZfmEBxaZG0",
      authDomain: "web-timer-93be4.firebaseapp.com",
      projectId: "web-timer-93be4",
      storageBucket: "web-timer-93be4.firebasestorage.app",
      messagingSenderId: "939471970714",
      appId: "1:939471970714:web:3b087c78d383e2b503da23"
    };
    // ▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲▲
  }

  // 初期化を試行
  // ※configがダミーのままだと、ここでエラーになるか、後のauth操作でエラーになります
  const app = initializeApp(config);
  auth = getAuth(app);
  db = getFirestore(app);

} catch (e) {
  console.error("Firebase Init Error:", e);
  firebaseInitError = e.message;
}

const appId = typeof __app_id !== 'undefined' ? __app_id : 'my-study-timer-v1';

// --- Sound Helper (Web Audio API) ---
const playAlarmSound = () => {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.type = 'square';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(1760, ctx.currentTime + 0.1);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.2);
    osc.frequency.setValueAtTime(1760, ctx.currentTime + 0.3);

    gain.gain.setValueAtTime(0.1, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.00001, ctx.currentTime + 0.5);

    osc.start();
    osc.stop(ctx.currentTime + 0.5);
  } catch (e) {
    console.error("Audio play failed", e);
  }
};

// --- Time Helpers ---
const formatTime = (seconds) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  }
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
};

const formatTimeShort = (seconds) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}時間${m}分`;
  return `${m}分`;
};

const formatDate = (date) => {
  if (!date) return '';
  return new Date(date.seconds * 1000).toLocaleString('ja-JP', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  });
};

export default function App() {
  const [user, setUser] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [authError, setAuthError] = useState(null); // 認証エラー用
  
  // --- Timer State ---
  const [timerMode, setTimerMode] = useState('pomodoro');
  const [pomoState, setPomoState] = useState('focus');
  
  // Settings
  const [focusDuration, setFocusDuration] = useState(25);
  const [breakDuration, setBreakDuration] = useState(5);
  const [isSoundEnabled, setIsSoundEnabled] = useState(true);

  // Counters
  const [isActive, setIsActive] = useState(false);
  const [timeLeft, setTimeLeft] = useState(focusDuration * 60);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [startTime, setStartTime] = useState(null);

  // Session Data
  const [subjects, setSubjects] = useState(['数学', '英語', '国語', '理科', '社会', 'プログラミング']);
  const [subject, setSubject] = useState('数学');
  const [newSubjectName, setNewSubjectName] = useState('');
  const [isAddingSubject, setIsAddingSubject] = useState(false);
  const [isEditingSubjects, setIsEditingSubjects] = useState(false);
  const [note, setNote] = useState('');

  // UI State
  const [view, setView] = useState('timer');
  const [wakeLock, setWakeLock] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const [isAlarming, setIsAlarming] = useState(false);

  // --- Auth & Init ---
  useEffect(() => {
    // もし初期化時点でエラーがあれば何もしない
    if (firebaseInitError) return;
    if (!auth) return;

    const initAuth = async () => {
      try {
        if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
          await signInWithCustomToken(auth, __initial_auth_token);
        } else {
          // 外部環境ではここが実行されます
          await signInAnonymously(auth);
        }
      } catch (e) {
        console.error("Auth Error:", e);
        setAuthError(e.message);
      }
    };
    initAuth();
    const unsubscribe = onAuthStateChanged(auth, setUser);
    
    const savedSubjects = localStorage.getItem('studyTimer_subjects');
    if (savedSubjects) {
      setSubjects(JSON.parse(savedSubjects));
    }
    
    return () => unsubscribe();
  }, []);

  // --- Firestore Sync ---
  useEffect(() => {
    if (!user || !db) return;
    const q = query(
      collection(db, 'artifacts', appId, 'users', user.uid, 'study_sessions'),
      orderBy('createdAt', 'desc')
    );
    // onSnapshotのエラーハンドリングを追加
    return onSnapshot(q, (snapshot) => {
      setSessions(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    }, (error) => {
      console.error("Firestore Error:", error);
      // 権限エラーなどが起きた場合のログ
    });
  }, [user]);

  // --- Timer Logic ---
  useEffect(() => {
    let interval = null;
    if (isActive) {
      interval = setInterval(() => {
        const now = Date.now();
        const totalElapsed = Math.floor((now - startTime) / 1000);

        if (timerMode === 'stopwatch') {
          setElapsedSeconds(totalElapsed);
        } else {
          const totalDuration = pomoState === 'focus' ? focusDuration * 60 : breakDuration * 60;
          const currentRemaining = totalDuration - totalElapsed;

          if (currentRemaining <= 0) {
            setTimeLeft(0);
            handleComplete();
          } else {
            setTimeLeft(currentRemaining);
          }
        }
      }, 200);
    }
    return () => clearInterval(interval);
  }, [isActive, startTime, timerMode, pomoState, focusDuration, breakDuration]);

  // --- Wake Lock ---
  const requestWakeLock = async () => {
    if (!('wakeLock' in navigator)) return;
    try {
      const lock = await navigator.wakeLock.request('screen');
      setWakeLock(lock);
      lock.addEventListener('release', () => setWakeLock(null));
    } catch (err) {
      console.warn("Wake Lock failed:", err);
    }
  };
  const releaseWakeLock = async () => {
    if (wakeLock) {
      try { await wakeLock.release(); } catch(e){}
      setWakeLock(null);
    }
  };

  // --- Actions ---
  const handleStart = () => {
    const now = Date.now();
    if (timerMode === 'stopwatch') {
      setStartTime(now - (elapsedSeconds * 1000));
    } else {
      const totalDuration = pomoState === 'focus' ? focusDuration * 60 : breakDuration * 60;
      const elapsed = totalDuration - timeLeft;
      setStartTime(now - (elapsed * 1000));
    }
    setIsActive(true);
    requestWakeLock();
    setIsAlarming(false);
  };

  const handlePause = () => {
    setIsActive(false);
    setStartTime(null);
    releaseWakeLock();
  };

  const handleReset = () => {
    setIsActive(false);
    setStartTime(null);
    releaseWakeLock();
    setIsAlarming(false);
    if (timerMode === 'stopwatch') {
      setElapsedSeconds(0);
    } else {
      setTimeLeft((pomoState === 'focus' ? focusDuration : breakDuration) * 60);
    }
  };

  const handleComplete = () => {
    setIsActive(false);
    setStartTime(null);
    releaseWakeLock();
    setIsAlarming(true);
    if (isSoundEnabled) {
      playAlarmSound();
      const alarmInterval = setInterval(playAlarmSound, 1000);
      setTimeout(() => clearInterval(alarmInterval), 4000);
    }
    if (navigator.vibrate) navigator.vibrate([500, 200, 500, 200, 500]);
  };

  const saveSession = async (seconds) => {
    if (!user || seconds < 60) return;
    try {
      await addDoc(collection(db, 'artifacts', appId, 'users', user.uid, 'study_sessions'), {
        subject: subject,
        durationSeconds: seconds,
        note: note,
        createdAt: serverTimestamp(),
        type: timerMode
      });
      setNote('');
    } catch (e) {
      console.error("Save failed", e);
      alert("保存に失敗しました。権限エラーの可能性があります。");
    }
  };

  const switchPomoMode = () => {
    setIsAlarming(false);
    const nextState = pomoState === 'focus' ? 'break' : 'focus';
    setPomoState(nextState);
    setTimeLeft((nextState === 'focus' ? focusDuration : breakDuration) * 60);
    setIsActive(false);
    setStartTime(null);
  };

  const handleStopAndSave = async () => {
    let duration = 0;
    if (timerMode === 'stopwatch') {
      duration = elapsedSeconds;
    } else {
      const total = (pomoState === 'focus' ? focusDuration : breakDuration) * 60;
      duration = total - timeLeft;
    }

    if (duration > 5) {
      if (confirm('このセッションを記録して終了しますか？')) {
        if (pomoState === 'focus' || timerMode === 'stopwatch') {
          await saveSession(duration);
        }
        handleReset();
        if (timerMode === 'pomodoro' && pomoState === 'focus' && timeLeft === 0) {
          switchPomoMode();
        }
      }
    } else {
      handleReset();
    }
  };

  const handleAddSubject = () => {
    if (newSubjectName.trim()) {
      const updated = [...subjects, newSubjectName.trim()];
      setSubjects(updated);
      setSubject(newSubjectName.trim());
      localStorage.setItem('studyTimer_subjects', JSON.stringify(updated));
      setNewSubjectName('');
      setIsAddingSubject(false);
    }
  };

  const handleDeleteSubject = (subjectToDelete) => {
    if (subjects.length <= 1) {
      alert("最後の1つは削除できません");
      return;
    }
    if (!confirm(`「${subjectToDelete}」を削除しますか？`)) return;

    const updated = subjects.filter(s => s !== subjectToDelete);
    setSubjects(updated);
    localStorage.setItem('studyTimer_subjects', JSON.stringify(updated));
    if (subject === subjectToDelete) {
      setSubject(updated[0]);
    }
  };

  const handleDurationChange = (type, val) => {
    const num = parseInt(val, 10);
    if (isNaN(num) || num < 1) return;
    if (type === 'focus') {
      setFocusDuration(num);
      if (!isActive && pomoState === 'focus' && timerMode === 'pomodoro') setTimeLeft(num * 60);
    } else {
      setBreakDuration(num);
      if (!isActive && pomoState === 'break' && timerMode === 'pomodoro') setTimeLeft(num * 60);
    }
  };

  // --- Statistics Logic ---
  const stats = useMemo(() => {
    const now = new Date();
    const todayStr = now.toLocaleDateString('ja-JP');
    let totalSeconds = 0;
    let todaySeconds = 0;
    const subjectMap = {};
    const last7DaysMap = {};

    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      last7DaysMap[d.toLocaleDateString('ja-JP')] = 0;
    }

    sessions.forEach(s => {
      const sDate = s.createdAt ? new Date(s.createdAt.seconds * 1000) : null;
      if (!sDate) return;
      const dateStr = sDate.toLocaleDateString('ja-JP');

      totalSeconds += s.durationSeconds;
      if (dateStr === todayStr) todaySeconds += s.durationSeconds;

      if (subjectMap[s.subject]) subjectMap[s.subject] += s.durationSeconds;
      else subjectMap[s.subject] = s.durationSeconds;

      if (last7DaysMap.hasOwnProperty(dateStr)) last7DaysMap[dateStr] += s.durationSeconds;
    });

    const subjectRanking = Object.entries(subjectMap)
      .map(([name, sec]) => ({ name, sec }))
      .sort((a, b) => b.sec - a.sec);

    const dailyChartData = Object.entries(last7DaysMap).map(([date, sec]) => ({
      date: date.slice(5),
      sec,
      height: sec === 0 ? 0 : Math.min(100, Math.max(10, (sec / 7200) * 100))
    }));

    return { totalSeconds, todaySeconds, subjectRanking, dailyChartData };
  }, [sessions]);


  // --- Error View ---
  // 設定エラーまたは認証エラーがある場合に表示
  if (firebaseInitError || authError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4 font-sans">
        <div className="bg-white p-6 md:p-8 rounded-xl shadow-xl max-w-md w-full border-l-4 border-red-500">
          <div className="flex items-center gap-3 text-red-600 mb-4">
            <AlertTriangle className="w-8 h-8" />
            <h2 className="text-xl font-bold">アプリの設定エラー</h2>
          </div>
          <p className="text-slate-600 mb-4 leading-relaxed">
            Firebaseの接続設定が正しくないため、アプリを起動できませんでした。
          </p>
          <div className="bg-slate-100 p-4 rounded-lg mb-4 text-sm text-slate-700">
            <strong>StackBlitzで実行している場合：</strong><br/>
            コード内の <code>const config = ...</code> の部分を、ご自身のFirebaseプロジェクトの設定値に書き換えてください。
            (<code>apiKey: "YOUR_API_KEY"</code> となっている箇所です)
          </div>
          <div className="text-xs font-mono text-red-500 bg-red-50 p-2 rounded break-all">
             Error: {firebaseInitError || authError}
          </div>
        </div>
      </div>
    );
  }

  // --- Main View ---

  return (
    <div className={`min-h-screen font-sans md:flex transition-colors duration-500 ${pomoState === 'break' && timerMode === 'pomodoro' ? 'bg-emerald-50 text-emerald-900' : 'bg-slate-50 text-slate-800'}`}>
      
      {/* Alarm Overlay */}
      {isAlarming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm animate-pulse">
          <div className="bg-white p-8 rounded-2xl shadow-2xl text-center max-w-sm w-full mx-4">
            <Bell className="w-16 h-16 text-amber-500 mx-auto mb-4 animate-bounce" />
            <h3 className="text-2xl font-bold mb-2">
              {pomoState === 'focus' ? '集中タイム終了！' : '休憩終了！'}
            </h3>
            <p className="mb-6 text-slate-600">
              {pomoState === 'focus' ? 'お疲れ様でした。休憩しましょう。' : 'さあ、次の集中タイムです。'}
            </p>
            <button 
              onClick={() => {
                setIsAlarming(false);
                if (pomoState === 'focus') {
                   saveSession(focusDuration * 60); 
                   switchPomoMode();
                } else {
                   switchPomoMode();
                }
              }}
              className="w-full bg-indigo-600 text-white py-3 rounded-xl font-bold hover:bg-indigo-700"
            >
              OK (次へ)
            </button>
          </div>
        </div>
      )}

      {/* Sidebar */}
      <nav className={`border-b md:border-b-0 md:border-r md:w-64 md:h-screen md:fixed flex md:flex-col p-4 z-10 sticky top-0 transition-colors ${pomoState === 'break' && timerMode === 'pomodoro' ? 'bg-emerald-100 border-emerald-200' : 'bg-white border-slate-200'}`}>
        <div className="font-bold text-xl mb-0 md:mb-8 flex items-center gap-2">
          <Clock className="w-6 h-6" />
          <span>StudyTrace</span>
        </div>
        
        <div className="flex md:flex-col gap-2 md:w-full overflow-x-auto md:overflow-visible">
          <button onClick={() => setView('timer')} className={`flex items-center gap-3 px-4 py-2 rounded-lg whitespace-nowrap ${view === 'timer' ? 'bg-black/5 text-black font-medium' : 'text-slate-600 hover:bg-black/5'}`}>
            <Monitor className="w-5 h-5" />
            <span className="md:inline">タイマー</span>
          </button>
          <button onClick={() => setView('stats')} className={`flex items-center gap-3 px-4 py-2 rounded-lg whitespace-nowrap ${view === 'stats' ? 'bg-black/5 text-black font-medium' : 'text-slate-600 hover:bg-black/5'}`}>
            <BarChart2 className="w-5 h-5" />
            <span className="md:inline">分析・グラフ</span>
          </button>
          <button onClick={() => setView('history')} className={`flex items-center gap-3 px-4 py-2 rounded-lg whitespace-nowrap ${view === 'history' ? 'bg-black/5 text-black font-medium' : 'text-slate-600 hover:bg-black/5'}`}>
            <History className="w-5 h-5" />
            <span className="md:inline">履歴</span>
          </button>
        </div>
        
        <div className="md:mt-auto pt-4 hidden md:block">
           <button onClick={() => setShowSettings(!showSettings)} className="flex items-center gap-2 text-slate-500 hover:text-slate-800 text-sm">
             <Settings className="w-4 h-4" /> 設定
           </button>
        </div>
      </nav>

      {/* Main */}
      <main className="flex-1 md:ml-64 p-4 md:p-8 max-w-4xl mx-auto w-full">
        
        {/* Settings Panel */}
        {showSettings && (
          <div className="mb-6 p-4 bg-white rounded-xl shadow-sm border border-slate-200 animate-fade-in">
            <h3 className="font-bold mb-4 flex items-center gap-2"><Settings className="w-4 h-4" /> タイマー設定</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className="block text-sm font-medium text-slate-600 mb-1">集中時間 (分)</label>
                <input type="number" value={focusDuration} onChange={(e) => handleDurationChange('focus', e.target.value)} className="w-full p-2 border rounded-lg" />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-600 mb-1">休憩時間 (分)</label>
                <input type="number" value={breakDuration} onChange={(e) => handleDurationChange('break', e.target.value)} className="w-full p-2 border rounded-lg" />
              </div>
              <div className="flex items-center gap-4">
                 <button onClick={() => setIsSoundEnabled(!isSoundEnabled)} className={`flex items-center gap-2 px-3 py-2 rounded-lg border ${isSoundEnabled ? 'bg-indigo-50 border-indigo-200 text-indigo-700' : 'bg-slate-50 border-slate-200 text-slate-500'}`}>
                   {isSoundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                   効果音 {isSoundEnabled ? 'ON' : 'OFF'}
                 </button>
              </div>
            </div>
            <button onClick={() => setShowSettings(false)} className="mt-4 text-sm text-indigo-600 hover:underline">閉じる</button>
          </div>
        )}

        {view === 'timer' && (
          <div className="flex flex-col items-center justify-center min-h-[80vh] gap-6 animate-fade-in">
            
            <div className="flex bg-slate-200 p-1 rounded-full mb-4">
              <button
                onClick={() => { setTimerMode('pomodoro'); handleReset(); }}
                className={`px-6 py-2 rounded-full text-sm font-bold transition-all ${timerMode === 'pomodoro' ? 'bg-white shadow-sm text-indigo-600' : 'text-slate-500'}`}
              >
                ポモドーロ
              </button>
              <button
                onClick={() => { setTimerMode('stopwatch'); handleReset(); }}
                className={`px-6 py-2 rounded-full text-sm font-bold transition-all ${timerMode === 'stopwatch' ? 'bg-white shadow-sm text-indigo-600' : 'text-slate-500'}`}
              >
                計測のみ
              </button>
            </div>

            <div className="w-full max-w-md">
              <div className="flex items-center justify-between mb-2">
                <label className="text-sm font-semibold opacity-70 flex items-center gap-2">
                  <BookOpen className="w-4 h-4" /> 科目
                </label>
                <div className="flex items-center gap-2">
                  {!isAddingSubject && !isEditingSubjects && (
                    <>
                      <button onClick={() => setIsEditingSubjects(true)} className="text-xs text-slate-400 hover:text-slate-600 px-2 py-1">編集</button>
                      <button onClick={() => setIsAddingSubject(true)} className="text-xs text-indigo-600 flex items-center gap-1 hover:underline px-2 py-1">
                        <Plus className="w-3 h-3" /> 追加
                      </button>
                    </>
                  )}
                  {isEditingSubjects && (
                    <button onClick={() => setIsEditingSubjects(false)} className="text-xs text-white bg-indigo-600 px-2 py-1 rounded hover:bg-indigo-700">
                      完了
                    </button>
                  )}
                </div>
              </div>
              
              {isAddingSubject ? (
                <div className="flex gap-2 mb-4">
                  <input
                    type="text"
                    value={newSubjectName}
                    onChange={(e) => setNewSubjectName(e.target.value)}
                    placeholder="新しい科目名"
                    className="flex-1 p-2 border border-slate-300 rounded-lg text-sm"
                    autoFocus
                  />
                  <button onClick={handleAddSubject} className="bg-indigo-600 text-white px-3 rounded-lg text-sm font-bold">追加</button>
                  <button onClick={() => setIsAddingSubject(false)} className="text-slate-500 px-2 text-sm">キャンセル</button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2 mb-4">
                  {subjects.map(s => (
                    <button
                      key={s}
                      onClick={() => isEditingSubjects ? handleDeleteSubject(s) : setSubject(s)}
                      disabled={isActive && !isEditingSubjects}
                      className={`relative px-3 py-1.5 rounded-full text-sm transition-all flex items-center gap-1
                        ${isEditingSubjects 
                          ? 'bg-slate-100 text-slate-600 hover:bg-red-100 hover:text-red-600 border border-slate-300 cursor-pointer' 
                          : (subject === s ? 'bg-slate-800 text-white shadow-md ring-2 ring-slate-300' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100')
                        }`}
                    >
                      {s}
                      {isEditingSubjects && <X className="w-3 h-3 text-current" />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className={`relative flex flex-col items-center justify-center w-72 h-72 rounded-full border-8 transition-all duration-500 
              ${timerMode === 'pomodoro' 
                ? (pomoState === 'focus' ? 'border-indigo-500 bg-indigo-50' : 'border-emerald-500 bg-emerald-50') 
                : 'border-slate-400 bg-white'} 
              ${isActive ? 'shadow-lg scale-105' : 'shadow-sm'}`}>
              
              {timerMode === 'pomodoro' && (
                <div className={`absolute top-16 text-sm font-bold uppercase tracking-widest ${pomoState === 'focus' ? 'text-indigo-500' : 'text-emerald-600'}`}>
                  {pomoState === 'focus' ? 'FOCUS' : 'BREAK'}
                </div>
              )}

              <div className="text-6xl font-mono font-bold text-slate-700 tracking-wider tabular-nums">
                {formatTime(timerMode === 'pomodoro' ? timeLeft : elapsedSeconds)}
              </div>
              
              <div className="text-slate-400 mt-2 font-medium text-sm flex items-center gap-1">
                 {isActive ? <span className="animate-pulse">● 計測中</span> : 'STOP'}
              </div>
            </div>

            <input
              type="text"
              placeholder="メモ (例: p.32-40, 英単語テスト)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full max-w-xs text-center bg-transparent border-b border-slate-300 focus:border-indigo-500 outline-none pb-1 transition-colors"
            />

            <div className="flex gap-4 mt-2">
              {!isActive ? (
                <button
                  onClick={handleStart}
                  className={`flex items-center gap-2 text-white px-8 py-4 rounded-full text-lg font-bold shadow-xl transition-transform hover:scale-105 active:scale-95 ${pomoState === 'break' && timerMode === 'pomodoro' ? 'bg-emerald-500 hover:bg-emerald-600' : 'bg-indigo-600 hover:bg-indigo-700'}`}
                >
                  <Play className="w-6 h-6 fill-current" />
                  スタート
                </button>
              ) : (
                <button
                  onClick={handlePause}
                  className="flex items-center gap-2 bg-amber-500 hover:bg-amber-600 text-white px-8 py-4 rounded-full text-lg font-bold shadow-xl transition-transform hover:scale-105 active:scale-95"
                >
                  <Pause className="w-6 h-6 fill-current" />
                  一時停止
                </button>
              )}

              <button
                onClick={handleStopAndSave}
                disabled={!isActive && (timerMode === 'pomodoro' ? timeLeft === focusDuration*60 : elapsedSeconds === 0)}
                className="flex items-center gap-2 px-6 py-4 rounded-full text-lg font-bold shadow-lg bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition-all hover:scale-105 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Square className="w-5 h-5 fill-current" />
                完了
              </button>
            </div>
            
            {timerMode === 'pomodoro' && (
              <button onClick={switchPomoMode} className="text-xs text-slate-400 hover:text-slate-600 underline">
                {pomoState === 'focus' ? '休憩へスキップ' : '集中へスキップ'}
              </button>
            )}
          </div>
        )}

        {view === 'stats' && (
          <div className="animate-fade-in pb-10">
            <h2 className="text-2xl font-bold text-slate-800 mb-6 flex items-center gap-2">
              <BarChart2 className="w-6 h-6 text-indigo-600" />
              学習分析
            </h2>
            
            {/* Overview Cards */}
            <div className="grid grid-cols-2 gap-4 mb-6">
              <div className="bg-white p-5 rounded-2xl border border-indigo-100 shadow-sm">
                <p className="text-slate-400 text-xs font-bold uppercase mb-1">Total Study Time</p>
                <p className="text-2xl font-bold text-indigo-600">{formatTimeShort(stats.totalSeconds)}</p>
                <p className="text-xs text-slate-400 mt-1">全期間の合計</p>
              </div>
              <div className="bg-white p-5 rounded-2xl border border-emerald-100 shadow-sm">
                <p className="text-slate-400 text-xs font-bold uppercase mb-1">Today</p>
                <p className="text-2xl font-bold text-emerald-600">{formatTimeShort(stats.todaySeconds)}</p>
                <p className="text-xs text-slate-400 mt-1">本日の学習</p>
              </div>
            </div>

            {/* Weekly Chart */}
            <div className="bg-white p-6 rounded-2xl border border-slate-100 shadow-sm mb-6">
              <h3 className="font-bold text-slate-700 mb-4 flex items-center gap-2">
                <Calendar className="w-4 h-4" /> 過去7日間の学習推移
              </h3>
              <div className="h-40 flex items-end justify-between gap-2">
                {stats.dailyChartData.map((d, i) => (
                  <div key={i} className="flex-1 flex flex-col items-center group relative">
                    {/* Tooltip */}
                    <div className="absolute -top-8 bg-slate-800 text-white text-[10px] px-2 py-1 rounded opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap z-10">
                      {formatTimeShort(d.sec)}
                    </div>
                    {/* Bar */}
                    <div 
                      className={`w-full max-w-[30px] rounded-t-lg transition-all duration-500 ${d.sec > 0 ? 'bg-indigo-500 hover:bg-indigo-600' : 'bg-slate-100'}`}
                      style={{ height: `${d.height}%` }}
                    ></div>
                    {/* Label */}
                    <div className="text-[10px] text-slate-400 mt-2 font-medium">{d.date}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* Subject Distribution */}
            <div className="bg-white p-6 rounded-2xl border border-slate-100 shadow-sm">
              <h3 className="font-bold text-slate-700 mb-4 flex items-center gap-2">
                <Tag className="w-4 h-4" /> 科目別ランキング
              </h3>
              <div className="space-y-4">
                {stats.subjectRanking.length > 0 ? stats.subjectRanking.map((s, index) => (
                  <div key={s.name}>
                    <div className="flex justify-between text-sm mb-1">
                      <span className="font-bold text-slate-700 flex items-center gap-2">
                         <span className="w-5 h-5 flex items-center justify-center bg-slate-100 rounded-full text-xs text-slate-500">{index + 1}</span>
                         {s.name}
                      </span>
                      <span className="text-slate-500">{formatTimeShort(s.sec)}</span>
                    </div>
                    <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div 
                        className="h-full bg-indigo-500 rounded-full"
                        style={{ width: `${(s.sec / stats.totalSeconds) * 100}%` }}
                      ></div>
                    </div>
                  </div>
                )) : (
                  <p className="text-sm text-slate-400">データがありません</p>
                )}
              </div>
            </div>

          </div>
        )}

        {view === 'history' && (
          <div className="animate-fade-in pb-10">
            <h2 className="text-2xl font-bold text-slate-800 mb-6 flex items-center gap-2">
              <History className="w-6 h-6 text-indigo-600" />
              学習履歴
            </h2>
            <div className="grid gap-3">
               {sessions.map((session) => (
                  <div key={session.id} className="bg-white p-4 rounded-xl border border-slate-100 shadow-sm flex justify-between items-center">
                    <div>
                      <div className="flex items-center gap-3 mb-1">
                        <span className="bg-slate-100 text-slate-600 px-2 py-0.5 rounded text-xs font-bold">
                          {session.subject}
                        </span>
                        <span className="text-xs text-slate-400">
                          {formatDate(session.createdAt)}
                        </span>
                         {session.type === 'pomodoro' && (
                           <span className="text-[10px] bg-red-50 text-red-500 px-1 rounded border border-red-100">
                             Pomo
                           </span>
                         )}
                      </div>
                      <div className="font-bold text-slate-700 text-lg">
                        {Math.floor(session.durationSeconds / 60)}分 {session.durationSeconds % 60}秒
                      </div>
                      {session.note && <p className="text-sm text-slate-500">{session.note}</p>}
                    </div>
                    <button 
                      onClick={async () => { if(confirm('削除しますか？')) await deleteDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'study_sessions', session.id)) }}
                      className="text-slate-300 hover:text-red-500 p-2"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
               ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}