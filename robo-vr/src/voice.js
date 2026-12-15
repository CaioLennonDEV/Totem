/**
 * Portuguese voice command & conversation listener using the Web Speech API.
 * Supports two modes:
 * - 'commands': fast navigation ("começar", "centralizar", "parar" / "voltar ao menu")
 * - 'conversation': live interim feedback + final user transcripts for AI,
 *   requiring unambiguous exit phrases (eliminating false positives on "para").
 */
function normalizeSpeech(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

const MAX_TRANSIENT_ERRORS = 5;

export class VoiceCommandManager {
  constructor(callbacks) {
    const cbs = typeof callbacks === 'function' ? { onCommand: callbacks } : callbacks || {};
    this.onCommand = cbs.onCommand || null;
    this.onTranscript = cbs.onTranscript || null;
    this.onInterim = cbs.onInterim || null;
    this.onStateChange = cbs.onStateChange || null;

    this.SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;
    this.recognition = null;
    this.enabled = false;
    this.userDisabled = false;
    this.paused = false;
    this.hiddenPaused = false;
    this.isListening = false;
    this.mode = 'commands'; // 'commands' | 'conversation'
    this.state = this.isSupported() ? 'off' : 'unavailable';

    this.restartTimer = null;
    this.finalFlushTimer = null;
    this.pendingFinalParts = [];
    this.consecutiveErrors = 0;
    this.lastCommand = '';
    this.lastCommandAt = 0;

    this.btn = document.getElementById('btn-voice');
    this._onVisibilityChange = this._onVisibilityChange.bind(this);
    document.addEventListener('visibilitychange', this._onVisibilityChange);

    this._bindButton();
    if (!this.isSupported()) {
      this._emitState('unavailable');
    }
  }

  isSupported() {
    return Boolean(this.SpeechRec);
  }

  _bindButton() {
    if (!this.btn) return;
    if (!this.isSupported()) {
      this.btn.textContent = 'VOZ: INDISPONÍVEL';
      this.btn.disabled = true;
      return;
    }

    this.btn.addEventListener('click', () => {
      this.toggle();
    });
  }

  _updateButton(label, active) {
    if (!this.btn) return;
    this.btn.textContent = label;
    this.btn.classList.toggle('active', Boolean(active));
  }

  _emitState(nextState) {
    this.state = nextState;
    this.onStateChange?.(nextState);
  }

  setMode(mode) {
    const normalized = mode === 'conversation' ? 'conversation' : 'commands';
    if (this.mode === normalized) return;
    this.mode = normalized;
    this._clearPendingTranscript();
  }

  toggle() {
    if (this.enabled) {
      this.userDisabled = true;
      this.disable();
    } else {
      this.userDisabled = false;
      this.enable();
    }
  }

  enable() {
    if (!this.isSupported()) {
      this._emitState('unavailable');
      return;
    }
    if (this.enabled) {
      if (this.paused) this.resume();
      return;
    }
    this.enabled = true;
    this.paused = false;
    this.hiddenPaused = document.hidden;
    this.consecutiveErrors = 0;
    this._updateButton('VOZ: ON', true);
    if (this.hiddenPaused) {
      this._emitState('paused');
      return;
    }
    this._startRecognition();
  }

  disable() {
    this.enabled = false;
    this.paused = false;
    this.hiddenPaused = false;
    this.consecutiveErrors = 0;
    this._clearTimers();
    this._clearPendingTranscript();
    this._stopRecognition();
    this._updateButton('VOZ: OFF', false);
    this._emitState(this.isSupported() ? 'off' : 'unavailable');
  }

  pause() {
    if (!this.enabled || this.paused) return;
    this.paused = true;
    this._clearTimers();
    this._clearPendingTranscript();
    this._stopRecognition();
    this._updateButton('VOZ: PAUSADA', true);
    this._emitState('paused');
  }

  resume() {
    if (!this.enabled) return;
    this.paused = false;
    if (document.hidden) {
      this.hiddenPaused = true;
      this._emitState('paused');
      return;
    }
    this.hiddenPaused = false;
    this.consecutiveErrors = 0;
    this._updateButton('VOZ: ON', true);
    this._startRecognition();
  }

  _onVisibilityChange() {
    if (!this.enabled) return;
    if (document.hidden) {
      this.hiddenPaused = true;
      this._clearTimers();
      this._clearPendingTranscript();
      this._stopRecognition();
      this._emitState('paused');
    } else if (this.hiddenPaused) {
      this.hiddenPaused = false;
      if (!this.paused) {
        this.consecutiveErrors = 0;
        this._startRecognition();
      }
    }
  }

  _clearTimers() {
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    clearTimeout(this.finalFlushTimer);
    this.finalFlushTimer = null;
  }

  _clearPendingTranscript() {
    clearTimeout(this.finalFlushTimer);
    this.finalFlushTimer = null;
    this.pendingFinalParts = [];
    this.onInterim?.('');
  }

  _stopRecognition() {
    if (this.recognition) {
      const rec = this.recognition;
      this.recognition = null;
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        try {
          rec.abort();
        } catch {
          // Ignore stop errors if already stopped
        }
      }
    }
    this.isListening = false;
  }

  _scheduleRestart(delayMs) {
    if (!this.enabled || this.paused || this.hiddenPaused || document.hidden) return;
    clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this._startRecognition();
    }, delayMs);
  }

  _startRecognition() {
    if (!this.enabled || this.paused || this.hiddenPaused || document.hidden || !this.SpeechRec) {
      return;
    }
    if (this.isListening || this.recognition) return;

    const rec = new this.SpeechRec();
    rec.lang = 'pt-BR';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 2;

    let lastErrorType = null;

    rec.onstart = () => {
      if (this.recognition !== rec) return;
      this.isListening = true;
      this._updateButton('VOZ: ON', true);
      this._emitState('listening');
    };

    rec.onresult = (event) => {
      if (this.recognition !== rec || !this.enabled || this.paused) return;
      this.consecutiveErrors = 0;
      this._handleResults(event);
    };

    rec.onerror = (event) => {
      if (this.recognition !== rec) return;
      lastErrorType = event?.error || 'unknown';

      if (
        lastErrorType === 'not-allowed' ||
        lastErrorType === 'service-not-allowed' ||
        lastErrorType === 'language-not-supported'
      ) {
        this.enabled = false;
        this.isListening = false;
        this.recognition = null;
        this._clearTimers();
        this._updateButton(
          lastErrorType === 'language-not-supported' ? 'VOZ: INDISPONÍVEL' : 'VOZ: SEM PERMISSÃO',
          false
        );
        this._emitState(lastErrorType === 'language-not-supported' ? 'unavailable' : 'error');
        return;
      }

      if (lastErrorType !== 'no-speech') {
        this.consecutiveErrors += 1;
        if (this.consecutiveErrors >= MAX_TRANSIENT_ERRORS) {
          this.enabled = false;
          this.isListening = false;
          this._clearTimers();
          this._stopRecognition();
          this._updateButton('VOZ: ERRO', false);
          this._emitState('error');
        }
      }
    };

    rec.onend = () => {
      if (this.recognition !== rec) return;
      this.isListening = false;
      this.recognition = null;

      if (!this.enabled) return;
      if (this.paused || this.hiddenPaused || document.hidden) {
        this._emitState('paused');
        return;
      }

      let delayMs = 350;
      if (lastErrorType === 'no-speech') {
        delayMs = 600;
      } else if (this.consecutiveErrors > 0) {
        delayMs = Math.min(8000, 500 * Math.pow(2, this.consecutiveErrors - 1));
      }
      this._scheduleRestart(delayMs);
    };

    this.recognition = rec;
    try {
      rec.start();
    } catch {
      this.recognition = null;
      this.isListening = false;
      this.consecutiveErrors += 1;
      if (this.consecutiveErrors >= MAX_TRANSIENT_ERRORS) {
        this.enabled = false;
        this._updateButton('VOZ: ERRO', false);
        this._emitState('error');
      } else {
        const backoff = Math.min(8000, 500 * Math.pow(2, this.consecutiveErrors - 1));
        this._scheduleRestart(backoff);
      }
    }
  }

  _handleResults(event) {
    if (this.mode === 'commands') {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        for (let alt = 0; alt < result.length; alt++) {
          const spoken = normalizeSpeech(result[alt].transcript);
          if (!spoken) continue;

          if (/\b(comec[ao]r?|iniciar|inicia)\b/.test(spoken)) {
            this._dispatchCommand('start');
            return;
          }
          if (/\b(recentraliz[ae]r?|centraliz[ae]r?)\b/.test(spoken)) {
            this._dispatchCommand('recenter');
            return;
          }
          if (/\b(parar|voltar\s+(?:ao|pro|para\s+o)\s+menu|encerrar)\b/.test(spoken)) {
            this._dispatchCommand('stop');
            return;
          }
        }
      }
      return;
    }

    // Conversation mode ('orbit' post-intro)
    let interimText = '';

    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const primaryRaw = String(result[0]?.transcript || '').trim();
      if (!primaryRaw) continue;

      const primaryNorm = normalizeSpeech(primaryRaw);

      if (this._matchesConversationExit(primaryNorm, result.isFinal)) {
        this._clearPendingTranscript();
        this._dispatchCommand('stop');
        return;
      }

      if (result.isFinal && this._matchesConversationRecenter(primaryNorm)) {
        this._clearPendingTranscript();
        this._dispatchCommand('recenter');
        return;
      }

      if (result.isFinal) {
        this.pendingFinalParts.push(primaryRaw);
      } else {
        interimText += (interimText ? ' ' : '') + primaryRaw;
      }
    }

    const preview = [...this.pendingFinalParts, interimText].filter(Boolean).join(' ').trim();
    if (preview) {
      this.onInterim?.(preview);
    }

    if (this.pendingFinalParts.length > 0) {
      clearTimeout(this.finalFlushTimer);
      const combined = this.pendingFinalParts.join(' ').trim();
      const endsWithPunctuation = /[.!?]$/.test(combined);
      const waitMs = interimText ? 900 : endsWithPunctuation ? 320 : 620;
      this.finalFlushTimer = setTimeout(() => {
        this._flushFinalTranscript();
      }, waitMs);
    }
  }

  _matchesConversationExit(normText, isFinal) {
    if (
      /\b(voltar\s+(?:ao|pro|para\s+o)\s+menu|encerrar(?:\s+a)?(?:\s+experiencia)?|parar\s+(?:a\s+)?(?:experiencia|tudo|agora)|sair\s+da\s+orbita)\b/.test(
        normText
      )
    ) {
      return true;
    }
    if (isFinal && /^(?:parar|encerrar|menu)[.!?]*$/.test(normText)) {
      return true;
    }
    return false;
  }

  _matchesConversationRecenter(normText) {
    return /^(?:re)?centraliz[ae]r?(?:\s+(?:a\s+)?(?:visao|camera|tela|tudo))?[.!?]*$/.test(
      normText
    );
  }

  _flushFinalTranscript() {
    clearTimeout(this.finalFlushTimer);
    this.finalFlushTimer = null;

    const fullText = this.pendingFinalParts.join(' ').trim();
    this.pendingFinalParts = [];
    this.onInterim?.('');

    if (!fullText || fullText.length < 2) return;
    if (this.mode !== 'conversation' || !this.enabled || this.paused) return;

    const norm = normalizeSpeech(fullText);
    if (this._matchesConversationExit(norm, true)) {
      this._dispatchCommand('stop');
      return;
    }
    if (this._matchesConversationRecenter(norm)) {
      this._dispatchCommand('recenter');
      return;
    }

    this.onTranscript?.(fullText);
  }

  _dispatchCommand(cmd) {
    const now = performance.now();
    if (cmd === this.lastCommand && now - this.lastCommandAt < 1200) {
      return;
    }
    if (this.lastCommand && cmd !== this.lastCommand && now - this.lastCommandAt < 500) {
      return;
    }
    this.lastCommand = cmd;
    this.lastCommandAt = now;
    this.onCommand?.(cmd);
  }
}
