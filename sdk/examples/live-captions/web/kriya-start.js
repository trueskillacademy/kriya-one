// Stand-in <kriya-start> custom element implementing the CONTRACT.md interface.
// Built in one self-contained file so it can be replaced directly by web/shared/kriya-start.js from sdk-start.
//
// Contract:
//   Property: source = { engines(): Promise<EnginesJSON>, save(choice): Promise<void>, start(choice): Promise<void> }
//   Attributes: app-name, seconds (default 3)
//   Events: kriya-started (detail: { choice }), kriya-cancelled
//   Behaviour:
//     - Engines with ready === false are shown greyed out with their why reason
//     - Saved engine missing or not ready: no countdown, says why
//     - Keyboard and screen reader usable; any key, click, or "Change" stops the countdown

const STYLES = `
:host {
  display: block;
  color: var(--ts-text, #0B1433);
  font-family: var(--ts-font-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
}
.card {
  background: var(--ts-surface, #FFFFFF);
  border: 1px solid var(--ts-border, #D5DBEA);
  border-radius: var(--ts-radius-lg, 16px);
  padding: 20px;
  box-shadow: var(--ts-shadow-2, 0 2px 8px rgba(17, 38, 114, .10));
  max-width: 520px;
  margin: 0 auto;
}
h2 {
  margin: 0 0 6px;
  font-size: 1.2rem;
  font-weight: 600;
  color: var(--ts-text, #0B1433);
}
.sub {
  margin: 0 0 16px;
  font-size: 0.9rem;
  color: var(--ts-text-muted, #5B6478);
}
.alert {
  margin: 0 0 14px;
  padding: 10px 12px;
  border-radius: var(--ts-radius-sm, 6px);
  background: var(--ts-warning-bg, #FEF3DC);
  color: var(--ts-text, #0B1433);
  border: 1px solid var(--ts-warning, #8A5300);
  font-size: 0.875rem;
}
.alert.error {
  background: var(--ts-danger-bg, #FBEAEB);
  border-color: var(--ts-danger, #C8323B);
}
.countdown-box {
  padding: 14px 16px;
  border-radius: var(--ts-radius-md, 10px);
  background: var(--ts-primary-tint, #F2F4FC);
  border: 1px solid var(--ts-border, #D5DBEA);
  margin-bottom: 16px;
}
.countdown-text {
  margin: 0 0 4px;
  font-size: 0.98rem;
  font-weight: 600;
  color: var(--ts-text, #0B1433);
}
.countdown-hint {
  margin: 0;
  font-size: 0.82rem;
  color: var(--ts-text-muted, #5B6478);
}
fieldset {
  border: 0;
  padding: 0;
  margin: 0 0 14px;
}
legend, label.field-label {
  display: block;
  font-size: 0.82rem;
  font-weight: 600;
  margin-bottom: 6px;
  color: var(--ts-text, #0B1433);
}
.engines {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.engine-opt {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--ts-radius-sm, 6px);
  border: 1px solid var(--ts-border, #D5DBEA);
  background: var(--ts-surface-raised, var(--ts-surface, #FFFFFF));
  cursor: pointer;
}
.engine-opt:has(input:checked) {
  border-color: var(--ts-primary, #112672);
  background: var(--ts-primary-tint, #F2F4FC);
}
.engine-opt.disabled {
  opacity: 0.55;
  cursor: not-allowed;
  background: var(--ts-surface-sunken, #EEF1F8);
}
.engine-opt input {
  margin-top: 3px;
  accent-color: var(--ts-primary, #112672);
}
.engine-name {
  font-weight: 600;
  font-size: 0.92rem;
  color: var(--ts-text, #0B1433);
}
.engine-why {
  display: block;
  font-size: 0.8rem;
  color: var(--ts-text-muted, #5B6478);
  margin-top: 2px;
}
.row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-bottom: 14px;
}
@media (max-width: 440px) {
  .row { grid-template-columns: 1fr; }
}
select {
  width: 100%;
  min-height: 38px;
  padding: 6px 10px;
  border-radius: var(--ts-radius-sm, 6px);
  border: 1px solid var(--ts-border-strong, #868DA3);
  background: var(--ts-surface, #FFFFFF);
  color: var(--ts-text, #0B1433);
  font: inherit;
  font-size: 0.9rem;
}
.check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.875rem;
  color: var(--ts-text, #0B1433);
  margin-bottom: 16px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
button {
  min-height: 38px;
  padding: 0 16px;
  border-radius: var(--ts-radius-sm, 6px);
  border: 1px solid var(--ts-border-strong, #868DA3);
  background: var(--ts-surface, #FFFFFF);
  color: var(--ts-text, #0B1433);
  font: inherit;
  font-size: 0.9rem;
  font-weight: 500;
  cursor: pointer;
}
button.primary {
  background: var(--ts-primary, #112672);
  border-color: var(--ts-primary, #112672);
  color: var(--ts-text-on-brand, #FFFFFF);
}
button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
button:focus-visible, select:focus-visible, input:focus-visible {
  outline: 2px solid var(--ts-focus, #4868DA);
  outline-offset: 2px;
}
`;

export class KriyaStartElement extends HTMLElement {
  static observedAttributes = ['app-name', 'seconds'];

  #source = null;
  #data = null;
  #loading = false;
  #starting = false;
  #error = '';
  #notice = '';
  #mode = 'loading'; // loading | countdown | pick | empty
  #choice = { engine: '', model: '', effort: '', auto: true };
  #left = 3;
  #timer = null;
  #onKeyStop = null;

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
  }

  get source() {
    return this.#source;
  }

  set source(val) {
    this.#source = val || null;
    if (this.isConnected && this.#source) void this.reload();
  }

  get appName() {
    return this.getAttribute('app-name') || 'Kriya App';
  }

  get seconds() {
    const n = Number(this.getAttribute('seconds'));
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3;
  }

  connectedCallback() {
    this.#render();
    if (this.#source && !this.#data && !this.#loading) void this.reload();
  }

  disconnectedCallback() {
    this.#stopCountdown();
  }

  attributeChangedCallback() {
    if (this.isConnected) this.#render();
  }

  async reload() {
    this.#stopCountdown();
    this.#error = '';
    this.#notice = '';
    if (!this.#source?.engines) {
      this.#mode = 'empty';
      this.#render();
      return;
    }
    this.#loading = true;
    this.#mode = 'loading';
    this.#render();
    try {
      const res = await this.#source.engines();
      this.#data = {
        engines: Array.isArray(res?.engines) ? res.engines : [],
        last: res?.last ?? null,
      };
      this.#initFromData();
    } catch (err) {
      this.#error = err?.message || 'Could not load AI engines from Kriya.';
      this.#mode = 'empty';
    } finally {
      this.#loading = false;
      this.#render();
    }
  }

  #initFromData() {
    const list = this.#data?.engines ?? [];
    const readyEngines = list.filter((e) => e.ready && (e.models?.length ?? 0) > 0);
    const last = this.#data?.last;

    if (readyEngines.length === 0) {
      this.#mode = 'pick';
      this.#notice = 'No AI engine is ready in Kriya yet.';
      return;
    }

    if (last) {
      const savedEng = list.find((e) => e.id === last.engine);
      if (!savedEng) {
        this.#notice = `Your previous engine (“${last.engine}”) is no longer available. Choose another to start.`;
        this.#pickDefault(readyEngines[0]);
        this.#mode = 'pick';
        return;
      }
      if (!savedEng.ready) {
        this.#notice = `${savedEng.label} is not ready: ${savedEng.why || 'unavailable'}. Choose another to start.`;
        this.#pickDefault(readyEngines[0]);
        this.#mode = 'pick';
        return;
      }
      const savedModel = (savedEng.models ?? []).find((m) => m.id === last.model) ?? savedEng.models[0];
      const efforts = savedEng.efforts ?? [];
      const savedEffort = efforts.includes(last.effort) ? last.effort : efforts[0] ?? '';
      this.#choice = {
        engine: savedEng.id,
        model: savedModel?.id ?? '',
        effort: savedEffort,
        auto: last.auto !== false,
      };
      if (this.#choice.auto) {
        this.#mode = 'countdown';
        this.#startCountdown();
        return;
      }
      this.#mode = 'pick';
      return;
    }

    this.#pickDefault(readyEngines[0]);
    this.#mode = 'pick';
  }

  #pickDefault(eng) {
    const efforts = eng.efforts ?? [];
    this.#choice = {
      engine: eng.id,
      model: eng.models?.[0]?.id ?? '',
      effort: efforts.includes('low') ? 'low' : efforts[0] ?? '',
      auto: true,
    };
  }

  #startCountdown() {
    this.#stopCountdown();
    this.#left = this.seconds;
    this.#onKeyStop = (e) => {
      if (this.#mode !== 'countdown') return;
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
      this.#interruptToPick();
    };
    globalThis.addEventListener('keydown', this.#onKeyStop, { capture: true });
    this.#timer = setInterval(() => {
      if (this.#mode !== 'countdown') return this.#stopCountdown();
      this.#left -= 1;
      if (this.#left <= 0) {
        this.#stopCountdown();
        void this.#doStart();
      } else {
        this.#render();
      }
    }, 1000);
  }

  #stopCountdown() {
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    if (this.#onKeyStop) {
      globalThis.removeEventListener('keydown', this.#onKeyStop, { capture: true });
      this.#onKeyStop = null;
    }
  }

  #interruptToPick() {
    this.#stopCountdown();
    if (this.#mode === 'countdown') {
      this.#mode = 'pick';
      this.#render();
    }
  }

  async #doStart() {
    if (this.#starting || !this.#source?.start) return;
    this.#stopCountdown();
    this.#starting = true;
    this.#error = '';
    this.#render();
    const choice = { ...this.#choice };
    try {
      if (typeof this.#source.save === 'function') {
        await this.#source.save(choice).catch(() => {});
      }
      await this.#source.start(choice);
      this.dispatchEvent(
        new CustomEvent('kriya-started', {
          bubbles: true,
          composed: true,
          detail: { choice },
        }),
      );
    } catch (err) {
      this.#error = err?.message || 'Could not start the AI worker.';
      this.#mode = 'pick';
    } finally {
      this.#starting = false;
      this.#render();
    }
  }

  #doCancel() {
    this.#stopCountdown();
    this.dispatchEvent(new CustomEvent('kriya-cancelled', { bubbles: true, composed: true }));
  }

  #selectedEngine() {
    return (this.#data?.engines ?? []).find((e) => e.id === this.#choice.engine) ?? null;
  }

  #render() {
    const root = this.shadowRoot;
    if (!root) return;
    const engines = this.#data?.engines ?? [];
    const selEng = this.#selectedEngine();
    const selModel = selEng?.models?.find((m) => m.id === this.#choice.model) ?? selEng?.models?.[0];
    const hasReady = engines.some((e) => e.ready && (e.models?.length ?? 0) > 0);

    root.innerHTML = '';
    const style = document.createElement('style');
    style.textContent = STYLES;
    root.append(style);

    const card = document.createElement('section');
    card.className = 'card';
    card.setAttribute('aria-label', `Start ${this.appName}`);

    const h2 = document.createElement('h2');
    h2.textContent = `Start ${this.appName}`;
    card.append(h2);

    const sub = document.createElement('p');
    sub.className = 'sub';
    sub.textContent = 'Choose the AI engine and model for the translation worker.';
    card.append(sub);

    if (this.#notice) {
      const n = document.createElement('div');
      n.className = 'alert';
      n.setAttribute('role', 'status');
      n.textContent = this.#notice;
      card.append(n);
    }

    if (this.#error) {
      const e = document.createElement('div');
      e.className = 'alert error';
      e.setAttribute('role', 'alert');
      e.textContent = this.#error;
      card.append(e);
    }

    if (this.#mode === 'loading') {
      const p = document.createElement('p');
      p.className = 'sub';
      p.setAttribute('aria-live', 'polite');
      p.textContent = 'Checking available AI engines…';
      card.append(p);
      root.append(card);
      return;
    }

    if (this.#mode === 'countdown' && selEng) {
      const box = document.createElement('div');
      box.className = 'countdown-box';
      box.setAttribute('aria-live', 'polite');
      box.addEventListener('pointerdown', (ev) => {
        if (ev.target.closest('button')) return;
        this.#interruptToPick();
      });

      const line = document.createElement('p');
      line.className = 'countdown-text';
      const effortPart = this.#choice.effort ? ` (${this.#choice.effort})` : '';
      line.textContent = this.#starting
        ? `Starting with ${selEng.label} · ${selModel?.label || this.#choice.model}${effortPart}…`
        : `Starting in ${this.#left} s with ${selEng.label} · ${selModel?.label || this.#choice.model}${effortPart}`;
      box.append(line);

      const hint = document.createElement('p');
      hint.className = 'countdown-hint';
      hint.textContent = 'Press any key or click Change to pick a different engine.';
      box.append(hint);
      card.append(box);

      const actions = document.createElement('div');
      actions.className = 'actions';

      const startNow = document.createElement('button');
      startNow.type = 'button';
      startNow.className = 'primary';
      startNow.disabled = this.#starting;
      startNow.textContent = this.#starting ? 'Starting…' : 'Start now';
      startNow.addEventListener('click', () => void this.#doStart());

      const changeBtn = document.createElement('button');
      changeBtn.type = 'button';
      changeBtn.disabled = this.#starting;
      changeBtn.textContent = 'Change';
      changeBtn.addEventListener('click', () => this.#interruptToPick());

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.disabled = this.#starting;
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => this.#doCancel());

      actions.append(startNow, changeBtn, cancelBtn);
      card.append(actions);
      root.append(card);
      return;
    }

    if (engines.length > 0) {
      const fs = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = 'AI provider';
      fs.append(legend);

      const listEl = document.createElement('div');
      listEl.className = 'engines';
      for (const eng of engines) {
        const lbl = document.createElement('label');
        lbl.className = `engine-opt${eng.ready ? '' : ' disabled'}`;
        if (!eng.ready) lbl.setAttribute('aria-disabled', 'true');

        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = 'kriya-engine';
        radio.value = eng.id;
        radio.checked = this.#choice.engine === eng.id;
        radio.disabled = !eng.ready || this.#starting;
        radio.addEventListener('change', () => {
          this.#choice.engine = eng.id;
          this.#choice.model = eng.models?.[0]?.id ?? '';
          const eff = eng.efforts ?? [];
          this.#choice.effort = eff.includes(this.#choice.effort) ? this.#choice.effort : eff[0] ?? '';
          this.#render();
        });

        const body = document.createElement('span');
        const nameSpan = document.createElement('span');
        nameSpan.className = 'engine-name';
        nameSpan.textContent = eng.label;
        body.append(nameSpan);

        if (!eng.ready) {
          const why = document.createElement('span');
          why.className = 'engine-why';
          why.textContent = eng.why || 'Not ready';
          body.append(why);
        }

        lbl.append(radio, body);
        listEl.append(lbl);
      }
      fs.append(listEl);
      card.append(fs);

      if (selEng && selEng.ready) {
        const row = document.createElement('div');
        row.className = 'row';

        const modelWrap = document.createElement('div');
        const modelLbl = document.createElement('label');
        modelLbl.className = 'field-label';
        modelLbl.htmlFor = 'ks-model';
        modelLbl.textContent = 'Model';
        const modelSel = document.createElement('select');
        modelSel.id = 'ks-model';
        modelSel.disabled = this.#starting;
        for (const m of selEng.models ?? []) {
          const opt = document.createElement('option');
          opt.value = m.id;
          opt.textContent = m.label;
          opt.selected = m.id === this.#choice.model;
          modelSel.append(opt);
        }
        modelSel.addEventListener('change', () => {
          this.#choice.model = modelSel.value;
        });
        modelWrap.append(modelLbl, modelSel);
        row.append(modelWrap);

        if ((selEng.efforts ?? []).length > 0) {
          const effWrap = document.createElement('div');
          const effLbl = document.createElement('label');
          effLbl.className = 'field-label';
          effLbl.htmlFor = 'ks-effort';
          effLbl.textContent = 'Effort';
          const effSel = document.createElement('select');
          effSel.id = 'ks-effort';
          effSel.disabled = this.#starting;
          for (const ef of selEng.efforts) {
            const opt = document.createElement('option');
            opt.value = ef;
            opt.textContent = ef.charAt(0).toUpperCase() + ef.slice(1);
            opt.selected = ef === this.#choice.effort;
            effSel.append(opt);
          }
          effSel.addEventListener('change', () => {
            this.#choice.effort = effSel.value;
          });
          effWrap.append(effLbl, effSel);
          row.append(effWrap);
        }

        card.append(row);

        const checkLbl = document.createElement('label');
        checkLbl.className = 'check-row';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = this.#choice.auto;
        cb.disabled = this.#starting;
        cb.addEventListener('change', () => {
          this.#choice.auto = cb.checked;
        });
        const cbTxt = document.createElement('span');
        cbTxt.textContent = `Connect automatically next time (${this.seconds} s countdown)`;
        checkLbl.append(cb, cbTxt);
        card.append(checkLbl);
      }
    }

    const actions = document.createElement('div');
    actions.className = 'actions';

    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'primary';
    startBtn.disabled = !hasReady || !selEng?.ready || this.#starting;
    startBtn.textContent = this.#starting ? 'Starting…' : 'Start';
    startBtn.addEventListener('click', () => void this.#doStart());

    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.disabled = this.#starting;
    retryBtn.textContent = 'Refresh';
    retryBtn.addEventListener('click', () => void this.reload());

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.disabled = this.#starting;
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => this.#doCancel());

    actions.append(startBtn, retryBtn, cancelBtn);
    card.append(actions);
    root.append(card);
  }
}

if (!customElements.get('kriya-start')) {
  customElements.define('kriya-start', KriyaStartElement);
}
