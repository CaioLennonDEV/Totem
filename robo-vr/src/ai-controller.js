/**
 * Orchestrates user-to-AI dialogue in orbit mode via the local /api/chat proxy.
 * Coordinates DialogPanel, RobotCompanion moods, VoiceCommandManager pause/resume,
 * and Audio feedback while guarding against stale responses across session resets.
 */
function createSessionId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `totem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export class AIConversationController {
  constructor({ dialogPanel, robot, voice, audio, getPhase, speakReplies = false } = {}) {
    this.dialogPanel = dialogPanel || null;
    this.robot = robot || null;
    this.voice = voice || null;
    this.audio = audio || null;
    this.getPhase = typeof getPhase === 'function' ? getPhase : () => 'orbit';
    this.speakReplies = Boolean(speakReplies);

    this.sessionId = createSessionId();
    this.sessionEpoch = 0;
    this.turnId = 0;
    this.inFlight = false;
    this.abortController = null;
    this.resumeTimer = null;
    this.idleTimer = null;
    this.history = [];
  }

  _isActiveOrbit(epoch) {
    return epoch === this.sessionEpoch && this.getPhase() === 'orbit';
  }

  _clearTimers() {
    clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  _cancelSpeech() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore synthesis cancel errors
      }
    }
  }

  _scheduleVoiceResume(epoch, delayMs = 400) {
    clearTimeout(this.resumeTimer);
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      if (!this._isActiveOrbit(epoch)) return;
      this.inFlight = false;
      this.voice?.resume?.();
    }, delayMs);
  }

  _scheduleIdleReturn(epoch, turnId, delayMs = 1400) {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (!this._isActiveOrbit(epoch) || turnId !== this.turnId) return;
      this.robot?.setMood?.('idle');
      const micOn = Boolean(this.voice?.enabled && !this.voice?.paused);
      this.dialogPanel?.setStatus?.(micOn ? 'OUVINDO...' : '', micOn);
    }, delayMs);
  }

  _speakReply(text, epoch, turnId) {
    if (
      !this.speakReplies ||
      typeof window === 'undefined' ||
      !('speechSynthesis' in window) ||
      typeof SpeechSynthesisUtterance === 'undefined'
    ) {
      this._scheduleVoiceResume(epoch, 400);
      this._scheduleIdleReturn(epoch, turnId, 1400);
      return;
    }

    this._cancelSpeech();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'pt-BR';
    utterance.rate = 1.04;

    const finish = () => {
      if (!this._isActiveOrbit(epoch) || turnId !== this.turnId) return;
      this.robot?.setMood?.('idle');
      const micWillResume = Boolean(this.voice?.enabled);
      this.dialogPanel?.setStatus?.(micWillResume ? 'OUVINDO...' : '', micWillResume);
      this._scheduleVoiceResume(epoch, 400);
    };

    utterance.onend = finish;
    utterance.onerror = finish;

    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      finish();
    }
  }

  async sendMessage(text) {
    const clean = String(text || '').trim();
    if (!clean) return null;
    if (this.getPhase() !== 'orbit') return null;
    if (this.inFlight) return null;

    const epoch = this.sessionEpoch;
    const turnId = ++this.turnId;
    this._clearTimers();
    this.inFlight = true;

    // Pause mic immediately while sending and displaying AI response
    this.voice?.pause?.();

    this.dialogPanel?.clearInterimUser?.();
    this.dialogPanel?.showText?.(clean, 'VOCÊ', 'PENSANDO...', true);
    this.robot?.setMood?.('thinking');
    this.audio?.playChirp?.('voiceConfirm');

    const controller = new AbortController();
    this.abortController = controller;
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, 32_000);

    try {
      const response = await fetch('./api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          message: clean,
          sessionId: this.sessionId,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);
      if (this.abortController === controller) {
        this.abortController = null;
      }

      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }

      if (!this._isActiveOrbit(epoch)) {
        return null;
      }

      if (!response.ok || !data || typeof data.reply !== 'string' || !data.reply.trim()) {
        const errMsg =
          data?.error || 'Não consegui falar com a IA agora. Tente perguntar novamente.';
        this.dialogPanel?.showText?.(errMsg, 'ROBO V1', 'ERRO', false);
        this.robot?.setMood?.('error');
        this.audio?.playChirp?.('voiceError');
        this._scheduleVoiceResume(epoch, 400);
        this._scheduleIdleReturn(epoch, turnId, 2000);
        return null;
      }

      const reply = data.reply.trim();
      this.history.push({ role: 'user', content: clean }, { role: 'assistant', content: reply });
      if (this.history.length > 20) {
        this.history = this.history.slice(-20);
      }

      this.dialogPanel?.showText?.(reply, 'ROBO V1', 'FALANDO', false);
      this.robot?.setMood?.('speaking');
      this.audio?.playChirp?.('greet');

      this._speakReply(reply, epoch, turnId);
      return reply;
    } catch (err) {
      clearTimeout(timeoutId);
      if (this.abortController === controller) {
        this.abortController = null;
      }

      if (!this._isActiveOrbit(epoch)) {
        return null;
      }

      const isTimeout = err?.name === 'AbortError';
      const errMsg = isTimeout
        ? 'A resposta demorou demais. Pode repetir sua pergunta?'
        : 'Sem conexão com o servidor de IA. Tente novamente.';

      this.dialogPanel?.showText?.(errMsg, 'ROBO V1', 'ERRO', false);
      this.robot?.setMood?.('error');
      this.audio?.playChirp?.('voiceError');
      this._scheduleVoiceResume(epoch, 400);
      this._scheduleIdleReturn(epoch, turnId, 2000);
      return null;
    }
  }

  reset() {
    this.sessionEpoch += 1;
    this.turnId += 1;
    this.sessionId = createSessionId();
    this._clearTimers();
    this._cancelSpeech();

    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch {
        // Ignore abort errors
      }
      this.abortController = null;
    }

    this.inFlight = false;
    this.history = [];
  }
}
