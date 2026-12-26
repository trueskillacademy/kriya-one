import{a as p,b as d}from"./7EF7TCKR.js";import{h as b,l as m}from"./LQT7J3TJ.js";import{g}from"./2BM6P2OY.js";import{b as n,f as l}from"./5C7XULRA.js";var f="data-office-language";function v(e){for(let t=e??null;t;){if(t instanceof Element){let o=t.getAttribute(f)??t.getAttribute("locale");if(o)return o}t=t.parentNode??(t instanceof ShadowRoot?t.host:null)}}function L(e){let t=e.activeElement;for(;t?.shadowRoot?.activeElement;)t=t.shadowRoot.activeElement;return t}function $(e,t){let o=v(e)??v(t&&L(t));if(o||!t)return o;let a=[...t.querySelectorAll(`[${f}]`)],i=new Set(a.map(r=>r.getAttribute(f)));return i.size===1?[...i][0]??void 0:void 0}function E(e,...t){if(e)for(let o of t)o.setAttribute(f,e)}var D=`/* The box is a native modal <dialog>, so it enters the top layer and sits above any other modal
   dialog on the page. The host's own overlay only stands in where showModal is unavailable. */
:host {
	position: fixed;
	inset: 0;
	z-index: calc(var(--office-z-popover) + 200);
	display: flex;
	align-items: center;
	justify-content: center;
	background: var(--office-overlay);
}
:host([data-modal]) {
	position: static;
	display: contents;
	background: none;
}
:host([hidden]) {
	display: none !important;
}
dialog.box {
	box-sizing: border-box;
	width: min(calc(100vw - 2 * var(--office-space-4)), 26rem);
	max-width: none;
	max-height: var(--office-dialog-max-height);
	margin: auto;
	padding: 0;
	overflow: auto;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-lg);
	background: var(--office-popover);
	color: var(--office-popover-foreground);
	box-shadow: var(--office-shadow-lg);
	font-family: var(--office-font);
	font-size: var(--office-font-size);
}
dialog.box:not([open]) {
	display: none;
}
:host(:not([data-modal])) dialog.box {
	position: relative;
	inset: auto;
}
dialog.box::backdrop {
	background: var(--office-overlay);
}
dialog.box:focus {
	outline: none;
}
.content {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-3);
	padding: var(--office-space-5);
}
h2 {
	margin: 0;
	font-size: var(--office-font-size-lg);
	font-weight: 600;
}
.message {
	margin: 0;
	overflow: auto;
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
label {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
}
input {
	box-sizing: border-box;
	width: 100%;
	min-height: var(--office-control-height-lg);
	padding: var(--office-space-1) var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
	background: var(--office-background);
	color: var(--office-foreground);
	font: inherit;
}
input:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
.actions {
	display: flex;
	flex-wrap: wrap;
	justify-content: flex-end;
	gap: var(--office-space-2);
}
button {
	box-sizing: border-box;
	min-width: var(--office-dialog-button-min-width);
	min-height: var(--office-control-height-lg);
	padding: var(--office-space-1-5) var(--office-space-3-5);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
	background: var(--office-surface);
	color: var(--office-foreground);
	font: 500 var(--office-font-size) / 1.2 var(--office-font);
	cursor: pointer;
	touch-action: manipulation;
}
button:hover {
	background: var(--office-selected);
}
button.primary {
	border-color: var(--office-accent);
	background: var(--office-accent);
	color: var(--office-accent-foreground);
}
button.danger {
	border-color: var(--office-danger);
	background: var(--office-danger);
	color: var(--office-danger-foreground);
}
button.primary:hover,
button.danger:hover {
	opacity: 0.9;
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
@media (pointer: coarse), (max-width: 767px) {
	button {
		min-height: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	dialog.box {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	dialog.box::backdrop {
		background: transparent;
	}
	button,
	button.primary,
	button.danger {
		border-color: ButtonText;
		background: ButtonFace;
		color: ButtonText;
	}
	button:hover {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
}
`,S=0,R=class extends m{static resultEvent="office-message-dialog-result";static styles=b(D);static properties={kind:{type:String},tone:{type:String},heading:{type:String},message:{type:String},confirmLabel:{type:String,attribute:"confirm-label"},cancelLabel:{type:String,attribute:"cancel-label"},inputLabel:{type:String,attribute:"input-label"},passwordPrompt:{type:Boolean,attribute:!1},value:{type:String},placeholder:{type:String}};settled=!1;returnFocus=null;uid=`office-message-${++S}`;constructor(){super(),this.kind="confirm",this.tone="default",this.heading="",this.message="",this.confirmLabel="OK",this.cancelLabel="Cancel",this.inputLabel="",this.passwordPrompt=!1,this.value="",this.placeholder="",this.addEventListener("keydown",e=>this.onKey(e))}connectedCallback(){let e=d(this.ownerDocument);this.returnFocus=e instanceof HTMLElement&&e!==this.ownerDocument.body?e:null,super.connectedCallback(),this.settled=!1,queueMicrotask(()=>{this.isConnected&&this.focusInitial()})}disconnectedCallback(){super.disconnectedCallback(),this.finish(!1);let e=this.returnFocus;this.returnFocus=null,e?.isConnected&&e.focus?.()}get input(){return this.renderRoot.querySelector("input")}openModal(){let e=this.renderRoot.querySelector("dialog.box");if(!(!e||e.open))try{e.showModal(),this.setAttribute("data-modal","")}catch{e.setAttribute("open",""),this.removeAttribute("data-modal")}}initialFocus(){return this.kind==="prompt"?this.input:this.renderRoot.querySelector(this.tone==="danger"&&this.kind==="confirm"?".cancel":".confirm")}focusInitial(){this.ensureRendered(),this.openModal();let e=this.renderRoot.querySelector(".box");(this.initialFocus()??e)?.focus(),this.kind==="prompt"&&this.input?.select()}takePassword(){let e=this.input;if(!this.passwordPrompt||e?.type!=="password")return"";let t=e.value;return e.value="",t}resultDetail(e){let t=e&&this.kind==="prompt"&&!this.passwordPrompt?this.input?.value??this.value:"";return{confirmed:e,value:t}}finish(e){if(this.settled)return;this.settled=!0;let{resultEvent:t}=this.constructor;this.fire(t,this.resultDetail(e))}dismiss(e){this.finish(!1)}accept(){this.finish(!0)}onKey(e){if(e.key==="Escape")e.preventDefault(),e.stopPropagation(),this.dismiss("escape");else if(e.key==="Enter"&&!e.isComposing){if(e.composedPath()[0]instanceof HTMLButtonElement)return;e.preventDefault(),e.stopPropagation(),this.accept()}else if(e.key==="Tab"){let t=this.renderRoot.querySelector(".box");if(!t)return;let o=p(t),a=d(this.ownerDocument),i=o.findIndex(s=>s===a),r=o.length-1;(i<0||!e.shiftKey&&i===r||e.shiftKey&&i===0)&&(e.preventDefault(),o[i<0||!e.shiftKey?0:r]?.focus())}}render(){let e=`${this.uid}-title`,t=`${this.uid}-body`;return n`
			<dialog
				class="box"
				role="alertdialog"
				aria-modal="true"
				aria-labelledby=${e}
				aria-describedby=${t}
				tabindex="-1"
				@click=${o=>{o.target===o.currentTarget&&this.dismiss("backdrop")}}
				@cancel=${o=>{o.preventDefault(),this.dismiss("escape")}}
			>
				<div class="content">${this.renderContent(e,t)}</div>
			</dialog>
		`}renderContent(e,t){let o=this.tone==="danger"?"confirm danger":"confirm primary",a=n`<button
			class=${o}
			type="button"
			@click=${()=>this.finish(!0)}
			>${this.confirmLabel}</button
		>`;return n`<h2 id=${e}>${this.heading}</h2>
			<p class="message" id=${t}>${this.message}</p>
			${this.kind==="prompt"?n`<label
							>${this.inputLabel?n`<span>${this.inputLabel}</span>`:l}<input
								type=${this.passwordPrompt?"password":"text"}
								.value=${this.value}
								placeholder=${this.placeholder}
								aria-label=${this.inputLabel||this.heading}
								aria-describedby=${t}
								autocomplete="off"
						/></label>`:l}
			<div class="actions">
				${this.confirmFirst?a:l}${this.kind==="alert"?l:n`<button class="cancel" type="button" @click=${()=>this.finish(!1)}
								>${this.cancelLabel}</button
							>`}${this.confirmFirst?l:a}
			</div>`}get confirmFirst(){return!1}},C=g("office-ui-message-dialog",()=>R),y=[],u=!1;function P(e){let t=typeof document>"u"?void 0:document;if(!e)return t?.body??null;if(e instanceof ShadowRoot)return e;if(e instanceof Document)return e.body;if(e instanceof Element){if(e.shadowRoot)return e.shadowRoot;let o=e.closest("[data-office-theme]");if(o)return o.shadowRoot??o;let a=e.getRootNode();return a instanceof ShadowRoot?a:e.ownerDocument.body??null}return t?.body??null}function F(e,t){let o=e.ownerDocument??(e instanceof Document?e:null),a=o?.defaultView?.customElements?.get(t),i=o?.createElement(t)??null;return!i||!a||!(i instanceof a)?null:i}function T(e,t){if(e.signal?.aborted)return t(e.fallback);let o=P(e.host);if(!o)return t(e.fallback);e.define();let a=F(o,e.tag);if(!a)return t(e.fallback);e.configure(a),E($(e.host,a.ownerDocument),a);let{resultEvent:i}=a.constructor,r=c=>{a.removeEventListener(i,h),e.signal?.removeEventListener("abort",s),a.remove(),t(c)},s=()=>r(e.fallback),h=c=>{c.stopPropagation();let x=c.detail;r(e.result(x))};a.addEventListener(i,h),e.signal?.addEventListener("abort",s,{once:!0}),o.appendChild(a)}function w(){if(u)return;let e=y.shift();if(!e)return;u=!0;let t=!1;e.run(()=>{t||(t=!0,u=!1,w())})}function A(e){return new Promise(t=>{y.push({run:o=>{let a=!1,i=r=>{a||(a=!0,t(r),o())};try{T(e,i)}catch{i(e.fallback)}}}),w()})}function k(e,t){let o;return A({tag:"office-ui-message-dialog",define:C,host:t.host,...t.signal?{signal:t.signal}:{},fallback:{confirmed:!1,value:""},result:a=>{if(!o)return a;let i=o.takePassword();return{confirmed:a.confirmed,value:a.confirmed?i:""}},configure:a=>{let i=a;if(e==="prompt"&&t.password){if(typeof i.takePassword!="function")throw new Error("Masked prompts are unavailable.");o=i,i.passwordPrompt=!0}i.kind=e,i.tone=t.tone??"default",i.heading=t.title,i.message=t.message,t.confirmLabel&&(i.confirmLabel=t.confirmLabel),t.cancelLabel&&(i.cancelLabel=t.cancelLabel),t.label&&(i.inputLabel=t.label),i.value=o?"":t.defaultValue??"",i.placeholder=t.placeholder??""}})}async function K(e){return(await k("confirm",e)).confirmed}async function _(e){await k("alert",e)}export{R as a,P as b,A as c,K as d,_ as e};
