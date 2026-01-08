const surface = document.getElementById("surface");
const statusEl = document.getElementById("status");

const videoEl = document.getElementById("camera");
const canvasEl = document.getElementById("frame");
const ctx = canvasEl.getContext("2d", { willReadFrequently: true });

/* ====== أوضاع ====== */
const Modes = {
  READ: "قراءة النص (OCR)",
  DESCRIBE: "وصف المشهد",
  OBJECTS: "تعرف على الأشياء",
};
const modeList = [Modes.READ, Modes.DESCRIBE, Modes.OBJECTS];
let modeIndex = 0;

/* ====== حالات ====== */
const State = {
  IDLE: "IDLE",
  LISTENING: "LISTENING",
  PROCESSING: "PROCESSING",
  SPEAKING: "SPEAKING",
  ERROR: "ERROR",
};
let currentState = State.IDLE;

let lastSpoken =
  "عين جاهز. قل: اقرأ النص. أو استخدم الضغط المطوّل للتحدث. اسحب للأسفل للمساعدة.";

/* ====== اهتزازات ====== */
function vibrate(pattern){
  if (navigator.vibrate) navigator.vibrate(pattern);
}
const Haptics = {
  ready: () => vibrate(30),
  listening: () => vibrate([0, 40, 60, 40]),
  captured: () => vibrate(80),
  processing: () => vibrate([0, 40, 200, 40, 200, 40, 200]),
  success: () => vibrate([0, 60, 80, 60, 80, 180]),
  error: () => vibrate(400),
  cancel: () => vibrate([0, 120, 80, 120]),
};

function setUIState(state, label){
  currentState = state;
  document.body.classList.remove("listening","processing","speaking","error");
  if (state === State.LISTENING) document.body.classList.add("listening");
  if (state === State.PROCESSING) document.body.classList.add("processing");
  if (state === State.SPEAKING) document.body.classList.add("speaking");
  if (state === State.ERROR) document.body.classList.add("error");
  statusEl.textContent = label ?? `جاهز · الوضع: ${modeList[modeIndex]}`;
}

/* ====== TTS ====== */
function speak(text){
  try{
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "ar-SA";
    u.rate = 0.95;
    u.onstart = () => setUIState(State.SPEAKING, "يتحدث…");
    u.onend = () => {
      setUIState(State.IDLE, `جاهز · الوضع: ${modeList[modeIndex]}`);
      Haptics.ready();
    };
    u.onerror = () => {
      setUIState(State.ERROR, "خطأ في الصوت");
      Haptics.error();
    };
    lastSpoken = text;
    window.speechSynthesis.speak(u);
  }catch{
    setUIState(State.ERROR, "تعذر تشغيل الصوت");
    Haptics.error();
  }
}
function stopSpeaking(){
  window.speechSynthesis.cancel();
}

/* ====== ASR (SpeechRecognition) ====== */
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null;

function canASR(){ return !!SpeechRecognition; }

function initASR(){
  if (!canASR()) return;
  rec = new SpeechRecognition();
  rec.lang = "ar-SA";
  rec.interimResults = false;
  rec.maxAlternatives = 1;

  rec.onstart = () => {
    setUIState(State.LISTENING, "يستمع…");
    Haptics.listening();
  };

  rec.onresult = (e) => {
    const text = e.results?.[0]?.[0]?.transcript?.trim() || "";
    Haptics.captured();
    handleCommandText(text);
  };

  rec.onerror = () => {
    setUIState(State.ERROR, "تعذر الاستماع");
    Haptics.error();
    speak("تعذر الاستماع. حاول مرة أخرى.");
  };

  rec.onend = () => {
    if (currentState === State.LISTENING){
      setUIState(State.IDLE, `جاهز · الوضع: ${modeList[modeIndex]}`);
    }
  };
}

function startListening(){
  if (!canASR()){
    speak("التعرف على الصوت غير مدعوم في هذا المتصفح. جرب كروم على أندرويد.");
    return;
  }
  try{ rec.start(); } catch {}
}
function stopListening(){
  if (!rec) return;
  try{ rec.stop(); } catch {}
}

/* ====== Intent Router ====== */
function includesAny(text, arr){ return arr.some(k => text.includes(k)); }

function detectIntent(text){
  const t = (text || "").replace(/\s+/g," ").trim();

  if (includesAny(t, ["مساعدة","ساعدني","وش الأوامر","ماهي الأوامر","كيف"])) return "HELP";
  if (includesAny(t, ["كرر","أعد","عيد","كررها"])) return "REPEAT";
  if (includesAny(t, ["إيقاف","وقف","إلغاء","الغاء","اسكت"])) return "CANCEL";
  if (includesAny(t, ["بدل","غيّر الوضع","تبديل","الوضع التالي"])) return "NEXT_MODE";

  if (includesAny(t, ["اقرأ","قراءة","اقرأ النص","اقرأ المكتوب"])) return "READ_TEXT";
  if (includesAny(t, ["صف","وصف","صف المشهد","إيش قدامي","ايش قدامي","ما أمامي","ما امامي"])) return "DESCRIBE_SCENE";
  if (includesAny(t, ["تعرف","وش هذا","ما هذا","حدد الأشياء","حدد الاشياء"])) return "DETECT_OBJECTS";

  return "UNKNOWN";
}

/* ====== الكاميرا والتقاط إطار ====== */
let stream = null;

async function ensureCamera(){
  if (stream) return true;
  try{
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
      audio: false
    });
    videoEl.srcObject = stream;
    await videoEl.play();
    return true;
  }catch(e){
    setUIState(State.ERROR, "لم يتم السماح بالكاميرا");
    Haptics.error();
    speak("لم يتم السماح بالكاميرا. رجاءً فعّل الإذن ثم أعد المحاولة.");
    return false;
  }
}

function captureFrameToCanvas(){
  const w = videoEl.videoWidth || 1280;
  const h = videoEl.videoHeight || 720;

  canvasEl.width = w;
  canvasEl.height = h;
  ctx.drawImage(videoEl, 0, 0, w, h);

  // تحويل الصورة إلى Base64 PNG
  return canvasEl.toDataURL("image/png");
}

/* ====== OCR عربي باستخدام Tesseract.js ====== */
async function runOCR(imageDataUrl){
  // إعداد OCR: العربية + الإنجليزية (للمختلط)
  const { data } = await Tesseract.recognize(
    imageDataUrl,
    "ara+eng",
    {
      logger: (m) => {
        // تحديث تقدّم بسيط
        if (m.status === "recognizing text" && m.progress != null){
          const p = Math.round(m.progress * 100);
          setUIState(State.PROCESSING, `OCR يعالج… ${p}%`);
        }
      }
    }
  );

  // تنقية بسيطة للنص
  const text = (data.text || "").replace(/\s+\n/g, "\n").trim();
  return text;
}

/* ====== تنفيذ الأوامر ====== */
let busy = false;

async function handleCommandText(text){
  if (busy) return;

  if (!text){
    speak("لم ألتقط كلامًا واضحًا. حاول مرة أخرى.");
    return;
  }

  setUIState(State.PROCESSING, "يعالج…");
  Haptics.processing();

  const intent = detectIntent(text);

  if (intent === "HELP"){
    Haptics.success();
    speak("الأوامر: اقرأ النص. صف ما أمامي. كرر. إيقاف. اسحب للأعلى لتبديل الوضع.");
    return;
  }
  if (intent === "REPEAT"){
    Haptics.success();
    speak(lastSpoken);
    return;
  }
  if (intent === "CANCEL"){
    busy = false;
    stopSpeaking();
    stopListening();
    Haptics.cancel();
    speak("تم الإيقاف.");
    return;
  }
  if (intent === "NEXT_MODE"){
    nextMode(true);
    return;
  }

  // التنفيذ الفعلي في النسخة الأولية: OCR كامل
  if (intent === "READ_TEXT"){
    busy = true;
    try{
      const ok = await ensureCamera();
      if (!ok){ busy = false; return; }

      setUIState(State.PROCESSING, "التقاط صورة…");
      Haptics.processing();

      // التقاط الصورة
      const img = captureFrameToCanvas();

      setUIState(State.PROCESSING, "OCR يعالج…");
      Haptics.processing();

      const out = await runOCR(img);

      if (!out){
        Haptics.error();
        speak("لم أجد نصًا واضحًا. قرّب الورقة وحسّن الإضاءة ثم حاول مرة أخرى.");
        busy = false;
        return;
      }

      Haptics.success();
      speak(`النص المقروء: ${out}`);
      busy = false;
      return;

    }catch(e){
      setUIState(State.ERROR, "فشل OCR");
      Haptics.error();
      speak("حدث خطأ أثناء قراءة النص. حاول مرة أخرى مع إضاءة أفضل.");
      busy = false;
      return;
    }
  }

  // Placeholder لباقي الأوضاع (حتى تكتمل لاحقًا)
  if (intent === "DESCRIBE_SCENE"){
    Haptics.success();
    speak("وصف المشهد سيتم إضافته في المرحلة التالية. حاليًا القراءة تعمل بالكامل.");
    return;
  }
  if (intent === "DETECT_OBJECTS"){
    Haptics.success();
    speak("التعرف على الأشياء سيتم إضافته في المرحلة التالية. حاليًا القراءة تعمل بالكامل.");
    return;
  }

  Haptics.error();
  speak("لم أفهم الأمر. قل: مساعدة لمعرفة الأوامر.");
}

/* ====== تبديل الوضع ====== */
function nextMode(withVoice){
  modeIndex = (modeIndex + 1) % modeList.length;
  setUIState(State.IDLE, `جاهز · الوضع: ${modeList[modeIndex]}`);
  Haptics.ready();
  if (withVoice) speak(`تم تغيير الوضع إلى: ${modeList[modeIndex]}`);
}

/* ====== الإيماءات ====== */
let touchStartX = 0;
let touchStartY = 0;
let touchStartTime = 0;
let longPressTimer = null;
let longPressActive = false;

const SWIPE_MIN_DIST = 60;
const TAP_MAX_TIME = 220;
const LONG_PRESS_TIME = 350;

function onPointerDown(e){
  e.preventDefault();
  touchStartX = e.clientX;
  touchStartY = e.clientY;
  touchStartTime = Date.now();
  longPressActive = false;

  longPressTimer = setTimeout(() => {
    longPressActive = true;
    startListening(); // push-to-talk يبدأ
  }, LONG_PRESS_TIME);
}

function onPointerMove(e){
  const dx = e.clientX - touchStartX;
  const dy = e.clientY - touchStartY;
  if (Math.abs(dx) > 12 || Math.abs(dy) > 12){
    clearTimeout(longPressTimer);
  }
}

function onPointerUp(e){
  e.preventDefault();
  clearTimeout(longPressTimer);

  const dx = e.clientX - touchStartX;
  const dy = e.clientY - touchStartY;
  const dt = Date.now() - touchStartTime;

  if (longPressActive){
    stopListening(); // عند رفع الإصبع
    return;
  }

  const absX = Math.abs(dx);
  const absY = Math.abs(dy);

  if (absX > SWIPE_MIN_DIST || absY > SWIPE_MIN_DIST){
    if (absX > absY){
      if (dx > 0) gestureRight(); else gestureLeft();
    }else{
      if (dy > 0) gestureDown(); else gestureUp();
    }
    return;
  }

  if (dt <= TAP_MAX_TIME){
    gestureTap();
  }
}

function gestureTap(){
  startListening();
}
function gestureRight(){
  Haptics.ready();
  speak(lastSpoken);
}
function gestureLeft(){
  Haptics.cancel();
  stopSpeaking();
  stopListening();
  speak("تم الإيقاف.");
}
function gestureDown(){
  Haptics.ready();
  speak("مساعدة. قل: اقرأ النص. أو اسحب للأعلى لتبديل الوضع. يمين للتكرار. يسار للإيقاف.");
}
function gestureUp(){
  nextMode(true);
}

/* ====== إقلاع ====== */
function boot(){
  initASR();

  setUIState(State.IDLE, `جاهز · الوضع: ${modeList[modeIndex]}`);
  Haptics.ready();
  speak(lastSpoken);

  surface.addEventListener("pointerdown", onPointerDown, { passive:false });
  surface.addEventListener("pointermove", onPointerMove, { passive:false });
  surface.addEventListener("pointerup", onPointerUp, { passive:false });
  surface.addEventListener("pointercancel", onPointerUp, { passive:false });

  document.addEventListener("gesturestart", (e) => e.preventDefault(), { passive:false });
}

boot();