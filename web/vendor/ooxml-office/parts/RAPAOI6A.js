import{a as k}from"./LPJIIYT3.js";import"./CI53Y46J.js";import{h as y,l as x}from"./LQT7J3TJ.js";import{g}from"./2BM6P2OY.js";import{a as l}from"./GJEEXF45.js";import"./RU4CZU7U.js";import{b as w,f as b}from"./5C7XULRA.js";import"./GTXINLME.js";var D="ooxml-office-add-in:1",E={word:"Word",excel:"Excel",powerpoint:"PowerPoint"},z=new Set(["Document.Read.User","Document.ReadAll.User","Document.ReadWrite.User"]),A=new Set(["Document.Write.User","Document.ReadWrite.User"]);function R(e){if(!e||typeof e!="object"||!("id"in e)||typeof e.id!="number"||!Number.isSafeInteger(e.id)||e.id<1||!("method"in e)||typeof e.method!="string"||e.method.length>64)return;let t=e.id,i=e.method;if(i==="setSelectedDataAsync")return!("value"in e)||typeof e.value!="string"||e.value.length>32768?void 0:{id:t,method:i,value:e.value};if(!("value"in e))return{id:t,method:i}}function $(e,t,i){switch(e.method){case"getSelectedDataAsync":{if(!t.some(o=>z.has(o)))return{error:"This add-in has no permission to read the selection."};let r=i?.readText();return r!==void 0&&r.length<=32768?{value:r}:{error:"Text selection is unavailable or exceeds the size limit."}}case"setSelectedDataAsync":return t.some(r=>A.has(r))?e.value!==void 0&&i?.writeText(e.value)?{value:null}:{error:"The current selection cannot be edited as text."}:{error:"This add-in has no permission to change the selection."};default:return{error:"This Office.js operation is unsupported."}}}function S(e,t){let i=e.data;return!!t&&e.source===t&&e.origin==="null"&&e.ports.length===1&&!!i&&typeof i=="object"&&"protocol"in i&&i.protocol===D&&"kind"in i&&i.kind==="connect"}var I=class{constructor(e,t){this.host=e,this.update=t}host;update;value=320;min=180;max=640;#e;layout(){let e=this.host.parentElement?.clientWidth;e&&(this.max=Math.min(640,e-Math.min(320,Math.floor(e/2))),this.min=Math.min(180,this.max)),this.resize(this.value)}resize(e){this.value=Math.min(this.max,Math.max(this.min,Math.round(e))),this.host.style.setProperty("--add-in-pane-width",`${this.value}px`),this.update()}direction(){return this.host.ownerDocument.defaultView?.getComputedStyle(this.host).direction==="rtl"?1:-1}key=e=>{let t=this.direction(),i=e.key==="Home"?this.min:e.key==="End"?this.max:e.key==="ArrowLeft"?this.value-16*t:e.key==="ArrowRight"?this.value+16*t:void 0;i!==void 0&&(e.preventDefault(),e.stopPropagation(),this.resize(i))};press=e=>{e.button!==0||!(e.currentTarget instanceof HTMLElement)||(e.currentTarget.focus(),e.currentTarget.setPointerCapture(e.pointerId),this.#e={width:this.value,start:e.clientX,direction:this.direction()})};move=e=>{let t=this.#e;t&&this.resize(t.width+(e.clientX-t.start)*t.direction)};release=()=>{this.#e=void 0}},_=`:host {
	display: flex;
	order: 2;
	flex: 0 0 var(--add-in-pane-width, 320px);
	min-inline-size: 0;
	min-block-size: 0;
	box-sizing: border-box;
	overflow: var(--_office-look-clip, visible);
	border: var(--_office-look-card-edge, 0);
	border-radius: var(--_office-look-surface-radius, 0);
	box-shadow: var(--_office-look-card-shadow, none);
}
.resize {
	flex: 0 0 8px;
	border-inline-end: 1px solid var(--office-border);
	cursor: col-resize;
	touch-action: none;
	background: var(--office-background);
}
.resize:hover,
.resize:focus-visible {
	background: var(--office-accent);
}
.resize:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
office-ui-task-pane {
	flex: 1;
}
office-ui-task-pane::part(body) {
	display: flex;
	flex-direction: column;
	padding: 0;
}
[role='status'] {
	padding-inline: var(--office-space-3);
}
iframe {
	flex: 1;
	width: 100%;
	min-height: 0;
	border: 0;
}
`,M=class extends x{static styles=y(_);#e;#a;#t="";#r=new I(this,()=>this.requestUpdate());#o;#i;show(e){this.#e=e;let t=this.ownerDocument.defaultView;if(!t)return;let i=this.parentElement;i&&t.ResizeObserver&&(this.#o=new t.ResizeObserver(()=>this.#r.layout()),this.#o.observe(i)),this.#r.layout();let r=this.ownerDocument.createElement("iframe");r.title=e.name,r.setAttribute("sandbox","allow-scripts"),r.setAttribute("allow","camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'; usb 'none'"),r.referrerPolicy="no-referrer",r.setAttribute("credentialless",""),r.hidden=!0;let o,h=!1,u=0,f=0,d=()=>t.removeEventListener("message",p),m=t.setTimeout(()=>{d(),r.remove(),this.#t=e.t("The add-in did not connect to this editor."),this.requestUpdate()},1e4),p=a=>{if(!e.active()||!S(a,r.contentWindow)||(o=a.ports[0],!o))return;d(),t.clearTimeout(m);let s=o;s.onmessage=T=>{let n=R(T.data);if(!n||n.id<=f||!this.isConnected)return;f=n.id;let c;try{c=e.active()?++u<=256?$(n,e.permissions,e.selection):{error:"This task pane reached its request limit. Reopen it to continue."}:{error:"This add-in no longer has permission to run."}}catch{c={error:"The editor could not handle this selection request."}}s.postMessage({id:n.id,...c}),u>256&&s.close()},s.postMessage({kind:"ready",host:E[e.product],hasSelection:!!e.selection}),r.hidden=!1,this.#t="",this.requestUpdate()},v=()=>{e.active()||(this.remove(),e.restoreFocus())};for(let a of e.scopes)a.addEventListener(l,v);this.#i=()=>{d();for(let a of e.scopes)a.removeEventListener(l,v);t.clearTimeout(m),o?.close(),r.remove()},r.addEventListener("load",()=>{h&&(this.#i?.(),this.#i=void 0,this.#t=e.t("The add-in navigated away and was disconnected."),this.requestUpdate()),h=!0}),t.addEventListener("message",p),this.#t=e.t("Loading add-ins\u2026"),r.src=e.url.href,this.#a=r,this.requestUpdate()}connectedCallback(){super.connectedCallback(),this.#e&&!this.#i&&this.remove()}disconnectedCallback(){this.#o?.disconnect(),this.#i?.(),this.#i=void 0,super.disconnectedCallback()}render(){let e=this.#e;if(!e)return b;let t=()=>{this.remove(),e.restoreFocus()},i=this.#r;return w`<div
				class="resize"
				role="separator"
				tabindex="0"
				aria-label=${e.t("Resize add-in pane")}
				aria-controls="add-in-content"
				aria-orientation="vertical"
				aria-valuemin=${i.min}
				aria-valuemax=${i.max}
				aria-valuenow=${i.value}
				@keydown=${i.key}
				@pointerdown=${i.press}
				@pointermove=${i.move}
				@lostpointercapture=${i.release}
			></div
			><office-ui-task-pane
				id="add-in-content"
				.label=${e.name}
				.closeLabel=${e.t("Close")}
				@office-pane-close=${t}
			>
				<p role="status" ?hidden=${!this.#t}>${this.#t}</p>
				${this.#a}
			</office-ui-task-pane>`}},P=g("office-ui-add-in-pane",()=>M,[k]);function W(e,t){P(e.ownerDocument.defaultView?.customElements),e.querySelector("office-ui-add-in-pane")?.remove();let i=e.querySelector('[data-office-add-in-dock], [data-pptx-chrome="body"]')??e,r=e.ownerDocument.createElement("office-ui-add-in-pane");!("show"in r)||typeof r.show!="function"||(r.dataset.addInId=t.id,i.append(r),r.show(t),r.shadowRoot?.querySelector("office-ui-task-pane")?.focusHeading())}export{W as openAddInPane};
