import{a as p,b as n,c as a}from"./5UGP6TND.js";import{b as u}from"./BRCJI6ZE.js";import{g as d,k as l,l as f,o as h}from"./Y7QWONCA.js";import{b as r,c}from"./5C7XULRA.js";function b(e,t="glyph",i=!1){let o=u(e);return r`<svg
		class=${t}
		viewBox=${o?.viewBox??"0 0 20 20"}
		aria-hidden="true"
		?data-painted=${!!o}
		?hidden=${i}
	>${o?c`<path d=${o.d}></path>`:""}</svg>`}var m=`:host {
	display: none;
	position: fixed;
	inset: 0;
	z-index: 1000;
	align-items: center;
	justify-content: center;
}
:host([open]) {
	display: flex;
}
.backdrop {
	position: absolute;
	inset: 0;
	background: var(--office-overlay);
}
.box {
	position: relative;
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	width: var(--office-dialog-width);
	min-width: var(--office-dialog-min-width);
	max-width: var(--office-dialog-max-width);
	max-height: var(--office-dialog-max-height);
	background: var(--office-background);
	color: var(--office-foreground);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-lg);
	font-family: var(--office-font);
}
header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--office-space-2);
	padding: var(--office-space-3) var(--office-space-4);
	border-bottom: var(--office-border-width) solid var(--office-border);
}
h2 {
	margin: 0;
	font-size: var(--office-font-size-lg);
	font-weight: 600;
}
.body {
	padding: var(--office-space-4);
	overflow: auto;
	font-size: var(--office-font-size);
}
footer {
	display: flex;
	justify-content: flex-end;
	gap: var(--office-space-2);
	padding: var(--office-space-3) var(--office-space-4);
	border-top: var(--office-border-width) solid var(--office-border);
}
footer[hidden] {
	display: none;
}
.close {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	min-width: var(--office-target-size);
	min-height: var(--office-target-size);
	border: 0;
	background: transparent;
	color: inherit;
	cursor: pointer;
	border-radius: var(--office-radius);
}
.close svg {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
}
.close:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
}

@media (forced-colors: active) {
	.box {
		border-color: CanvasText;
		background: Canvas;
	}
	.backdrop {
		background: transparent;
	}
}
`,s=[],y=class extends h{static styles=l(m);static properties={open:f,heading:{type:String},dismissible:{type:String},closeLabel:{type:String,attribute:"close-label"}};returnFocus=null;tabbing=null;constructor(){super(),this.open=!1,this.heading="",this.dismissible=null,this.closeLabel=null,this.addEventListener("keydown",e=>this.onKey(e))}show(){this.open=!0}close(){this.requestClose("api")}requestClose(e){let t=this.dismissible!=="false";(e==="escape"||e==="backdrop")&&!t||this.fire("office-dialog-close",{reason:e},!0)&&(this.open=!1)}get box(){return this.renderRoot.querySelector(".box")}get closeButton(){return this.renderRoot.querySelector(".close")}tabStops(){return this.box?p(this.box):[]}onOpen(){let e=this.ownerDocument,t=n(e);this.returnFocus=t instanceof HTMLElement&&t!==e.body?t:null,this.register();let i=this.tabStops();(i.find(o=>o!==this.closeButton)??i[0]??this.box)?.focus()}onClose(){this.unregister();let e=this.returnFocus;this.returnFocus=null,e?.isConnected&&e.focus(),this.fire("office-dialog-closed",void 0)}register(){if(s.includes(this))return;s.push(this);let e=this.ownerDocument;e.addEventListener("keydown",this.onDocumentKey),e.addEventListener("keydown",this.onOutsideEscape,!0),e.addEventListener("keyup",this.onDocumentKeyUp,!0),e.addEventListener("focusin",this.onDocumentFocus,!0)}unregister(){let e=s.indexOf(this);e>=0&&s.splice(e,1),this.tabbing=null;let t=this.ownerDocument;t.removeEventListener("keydown",this.onDocumentKey),t.removeEventListener("keydown",this.onOutsideEscape,!0),t.removeEventListener("keyup",this.onDocumentKeyUp,!0),t.removeEventListener("focusin",this.onDocumentFocus,!0)}onDocumentKey=e=>this.onKey(e);onOutsideEscape=e=>{e.key==="Escape"&&!e.composedPath().includes(this)&&this.onKey(e)};onDocumentKeyUp=()=>{this.tabbing=null};onDocumentFocus=e=>{!this.tabbing||s.at(-1)!==this||a(this,e.composedPath()[0])||this.focusEnd(this.tabbing)};focusEnd(e){let t=this.tabStops();(e==="forward"?t[0]:t.at(-1))?.focus(),t.length===0&&this.box?.focus()}onKey(e){!this.open||e.defaultPrevented||s.at(-1)!==this||(e.key==="Escape"?(e.preventDefault(),e.stopPropagation(),this.requestClose("escape")):e.key==="Tab"&&this.onTab(e))}onTab(e){let t=e.shiftKey?"back":"forward";this.tabbing=t;let i=this.tabStops(),o=n(this.ownerDocument),g=o===(e.shiftKey?i[0]:i.at(-1)),v=o===this.box||!a(this,o);!g&&!v&&i.length>0||(e.preventDefault(),this.focusEnd(t))}connectedCallback(){super.connectedCallback(),this.open&&this.hasUpdated&&this.register()}disconnectedCallback(){super.disconnectedCallback(),this.unregister()}updated(e){e.has("open")&&(this.open?this.onOpen():e.get("open")!==void 0&&this.onClose())}render(){return r`
			<div class="backdrop" @click=${()=>this.requestClose("backdrop")}></div>
			<div
				class="box"
				part="box"
				role="dialog"
				aria-modal="true"
				aria-labelledby="title"
				tabindex="-1"
			>
				<header>
					<h2 id="title">${this.heading}</h2>
					<button
						class="close"
						type="button"
						aria-label=${this.closeLabel||"Close"}
						@click=${()=>this.requestClose("close-button")}
						>${b("close","icon")}</button
					>
				</header>
				<div class="body" part="body"><slot></slot></div>
				<footer ?hidden=${this.querySelector('[slot="footer"]')===null}>
					<slot name="footer" @slotchange=${()=>this.requestUpdate()}></slot>
				</footer>
			</div>
		`}},$=d("office-ui-dialog",()=>y);export{b as a,$ as b};
