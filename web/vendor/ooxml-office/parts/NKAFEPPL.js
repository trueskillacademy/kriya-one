import{a as xe,b as we,c as $e,d as Se,k as Te,n as ze,q as Ae,s as Ee,t as Ce,u as Le}from"./SI62SLSB.js";import{a as Fe,b as qe}from"./S42BV5D4.js";import{b as ke}from"./L4NCPO5M.js";import{a as Q,b as ye}from"./TXVN37VY.js";import{a as G}from"./WAYEBWCM.js";import{e as x}from"./CI53Y46J.js";import{e as ve,h as S,i as y,l as T}from"./LQT7J3TJ.js";import{g as $,h as O,i as b}from"./2BM6P2OY.js";import{a as q}from"./4GV2AGQD.js";import{a as A,b as E}from"./W6QK4MU5.js";import{a as v}from"./ENMIENNU.js";import{a as z}from"./JEHN3IFY.js";import{b as d,f as g}from"./5C7XULRA.js";import{b as he,d as pe}from"./VLHGUYIN.js";import{a as ge}from"./M5ASCKRP.js";import{A as be,L as me,M as W}from"./KRM4QATO.js";import{Db as ue,aa as te,ea as ie,fb as oe,gb as ae,hb as re,ib as C,ja as R,jb as L,kb as D,lb as se,mb as F,nb as ne,ob as K,tb as le,vb as ce,wb as de,xb as I,yb as fe}from"./3SNILYA3.js";var Qe=`:host {
	display: flex;
	align-items: center;
	gap: var(--office-space-3);
	min-height: var(--office-status-bar-height);
	padding: 0 var(--office-space-2);
	font-size: var(--office-font-size-xs);
	background: var(--_office-look-clear, var(--office-surface));
	color: var(--office-foreground);
	border-top: var(--office-border-width) solid var(--_office-look-clear, var(--office-border));
	font-family: var(--office-font);
}
::slotted([slot='end']) {
	margin-inline-start: auto;
}
.bar {
	display: contents;
}
[hidden] {
	display: none !important;
}
:host([data-controlled]) {
	display: block;
	flex: none;
	padding: 0;
	gap: 0;
}
:host([data-controlled]) .bar {
	box-sizing: border-box;
	display: flex;
	align-items: center;
	gap: var(--office-space-1);
	width: 100%;
	min-height: var(--office-status-bar-height);
	padding: var(--office-space-0) var(--_office-look-bar-inset, var(--office-space-2));
	color: var(--office-muted-foreground);
}
:host([data-controlled]) ::slotted([slot='end']) {
	margin-inline-start: 0;
}
.items {
	display: flex;
	flex: 0 1 auto;
	align-items: center;
	min-width: 0;
	overflow: hidden;
}
.item {
	flex: 0 1 auto;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
/* The page counter is the one text that stays whole. */
.item[aria-live] {
	flex: none;
}
.item + .item::before {
	content: '';
	display: inline-block;
	width: var(--office-border-width);
	height: var(--office-space-3);
	margin: 0 var(--office-space-2);
	vertical-align: middle;
	background: var(--office-border);
	opacity: var(--office-status-bar-separator-opacity);
}
.item.sr,
.item.sr::before {
	position: absolute;
	width: var(--office-space-px);
	height: var(--office-space-px);
	margin: calc(-1 * var(--office-space-px));
	padding: 0;
	overflow: hidden;
	clip-path: inset(50%);
	white-space: nowrap;
	border: 0;
}
.item.sr::before {
	display: none;
}
.item.saving {
	color: var(--office-warning);
}
.item.error {
	color: var(--office-danger);
}
.spacer {
	flex: 1;
}
.toggles,
.group {
	display: flex;
	align-items: center;
	gap: var(--office-space-0);
}
/* The cards look (look.ts) turns the view switcher and the zoom into pills. */
.group {
	border-radius: var(--_office-look-pill, 0);
	background: var(--_office-look-pill-track, transparent);
}
.group button {
	border-radius: var(--_office-look-pill, var(--office-radius-sm));
}
.sep {
	flex: none;
	width: var(--office-border-width);
	height: var(--office-space-3);
	margin: 0 var(--office-space-0);
	background: var(--office-border);
	opacity: var(--office-status-bar-separator-opacity);
}
.bar button {
	box-sizing: border-box;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: var(--office-space-1);
	min-width: var(--office-control-height-xs);
	min-height: var(--office-control-height-xs);
	padding: var(--office-space-1);
	border: 0;
	border-radius: var(--office-radius-sm);
	background: transparent;
	color: inherit;
	font: inherit;
	cursor: pointer;
	touch-action: manipulation;
}
.bar .text-action {
	display: inline-block;
	padding-inline: 0 var(--office-space-1);
}
.bar .text-action:focus-visible {
	outline-offset: calc(-1 * var(--office-focus-width));
}
.bar button:hover {
	background: var(--office-selected);
	color: var(--office-foreground);
}
.bar button[aria-pressed='true'] {
	color: var(--office-accent-ink);
}
.bar button:active {
	opacity: 0.8;
}
.bar button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
.bar svg {
	flex: none;
	width: var(--office-icon-size);
	height: var(--office-icon-size);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
.toggle svg,
.zoom-step svg {
	width: var(--office-icon-size-sm);
	height: var(--office-icon-size-sm);
}
.zoom-fit {
	min-width: var(--office-zoom-value-width);
	font-variant-numeric: tabular-nums;
}
@media (max-width: 767px) {
	.narrow-hide,
	.toggle .label {
		display: none !important;
	}
}
@media (pointer: coarse) {
	.bar button {
		min-width: var(--office-touch-target, 44px);
		min-height: var(--office-touch-target, 44px);
	}
}
@media (forced-colors: active) {
	:host {
		background: Canvas;
		color: CanvasText;
		border-top-color: CanvasText;
	}
	.bar button {
		color: ButtonText;
	}
	.bar button:hover {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
	.bar button[aria-pressed='true'] {
		border: var(--office-border-width) solid Highlight;
	}
	.bar button:focus-visible {
		outline-color: Highlight;
	}
	.sep,
	.item + .item::before {
		background: CanvasText;
	}
}
`,Pe=e=>`${Math.round(e)}%`,Ze=(e,t)=>`${Pe(e)}, ${t}`,Ye=class extends T{static activateEvent="office-status-activate";static styles=S(Qe);static properties={label:{type:String},hasCollaboration:{state:!0}};model;constructor(){super(),this.label=null,this.hasCollaboration=!1}get state(){return this.model}set state(e){this.model=e??void 0,this.toggleAttribute("data-controlled",this.model!==void 0),this.requestUpdate("state")}activate(e){this.fire(this.constructor.activateEvent,{id:e})}onKeydown(e){let{key:t,ctrlKey:i,metaKey:o,altKey:a}=e;(t===" "||t==="Enter")&&!i&&!o&&!a&&e.stopPropagation()}willUpdate(){this.setAttribute("role","group"),this.hasAttribute("aria-label")||this.setAttribute("aria-label",this.label??"Status")}button(e,t){return d`<button
			type="button"
			class=${e}
			data-id=${t.id}
			title=${t.label}
			aria-label=${t.label}
			aria-pressed=${v(t.pressed===void 0?void 0:String(t.pressed))}
			?hidden=${t.hidden===!0}
			?disabled=${t.disabled===!0}
			@click=${()=>this.activate(t.id)}
			@keydown=${this.onKeydown}
			>${x(t.icon,"icon")}${t.text?d`<span class="label">${t.text}</span>`:""}</button
		>`}zoomStep(e,t,i){return d`<button
			type="button"
			class="zoom-step"
			data-id=${e}
			title=${t}
			aria-label=${t}
			@click=${()=>this.activate(e)}
			@keydown=${this.onKeydown}
			>${x(i,"icon")}</button
		>`}render(){let e=this.model,t=e?.items??[],i=e?.toggles??[],o=e?.views||[],a=e?.zoom,r=o.every(l=>l.hidden===!0),n=i.every(l=>l.hidden===!0),s=!a||a.hidden===!0,c=a?Pe(a.percent):"",f=a?Ze(a.percent,a.fitLabel):"";return d`
			<div class="bar" part="bar">
				<span class="items" ?hidden=${t.length===0}>
					${z(t,l=>l.id,l=>l.action?d`<button
										type="button"
										class="item text-action"
										data-item=${l.id}
										title=${v(l.title)}
										@click=${()=>this.activate(l.id)}
										@keydown=${this.onKeydown}
										>${l.text}</button
									>`:d`<span
										class="item${l.tone==="saving"?" saving":""}${l.tone==="error"?" error":""}${l.narrowHide?" narrow-hide":""}${l.srOnly?" sr":""}"
										data-item=${l.id}
										title=${v(l.title)}
										aria-live=${v(l.live?"polite":void 0)}
										>${l.text}</span
									>`)}
				</span>
				<slot></slot>
				<span class="spacer" ?hidden=${!e}></span>
				<slot name="summary"></slot>
				<span class="toggles" ?hidden=${n}>
					${z(i,l=>l.id,l=>this.button("toggle",l))}
				</span>
				<i class="sep tight" aria-hidden="true" ?hidden=${r||n}></i>
				<div class="group views" part="views" ?hidden=${r}>
					${z(o,l=>l.id,l=>this.button("view",l))}
				</div>
				<i class="sep tight" aria-hidden="true" ?hidden=${!this.hasCollaboration}></i>
				<slot
					name="collaboration"
					@slotchange=${l=>this.hasCollaboration=l.target.assignedNodes().length>0}
				></slot>
				<slot name="end"></slot>
				<i class="sep tight" aria-hidden="true" ?hidden=${s}></i>
				<div class="group zoom" part="zoom" ?hidden=${s}>
					${this.zoomStep("zoomOut",a?.outLabel??"",a?.outIcon??"minus")}
					<button
						type="button"
						class="zoom-fit"
						data-id="zoomFit"
						title=${a?.fitLabel??""}
						aria-label=${f}
						@click=${()=>this.activate("zoomFit")}
						@keydown=${this.onKeydown}
						>${c}</button
					>${this.zoomStep("zoomIn",a?.inLabel??"",a?.inIcon??"plus")}</div
				>
			</div>
		`}},zi=$("office-ui-status-bar",()=>Ye),Xe=`:host {
	display: inline-flex;
	align-items: center;
	gap: var(--office-space-0);
	font-size: var(--office-font-size-xs);
	color: var(--office-foreground);
	font-family: var(--office-font);
}
button {
	box-sizing: border-box;
	display: inline-grid;
	place-items: center;
	min-width: var(--office-target-size);
	min-height: var(--office-target-size);
	padding: 0;
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
	background: transparent;
	color: inherit;
	font: inherit;
	font-size: var(--office-font-size-lg);
	line-height: 1;
	cursor: pointer;
}
button:hover:not(:disabled) {
	background: var(--office-background);
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
button:disabled {
	opacity: 0.5;
	cursor: not-allowed;
}
input {
	width: var(--office-zoom-slider-width);
	min-width: var(--office-zoom-slider-min-width);
	margin: 0 var(--office-space-0);
}
output {
	min-width: var(--office-zoom-value-width);
	text-align: center;
	font-variant-numeric: tabular-nums;
}
svg {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
:host(:not([fit])) .fit {
	display: none;
}

@media (pointer: coarse), (max-width: 767px) {
	input {
		flex: 1;
	}
}
@media (forced-colors: active) {
	button {
		color: ButtonText;
	}
	button:disabled {
		color: GrayText;
	}
}
`,je=`.office-range-control {
	accent-color: var(--office-accent);
}
.office-range-control:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
.office-range-control:disabled {
	opacity: 0.5;
	cursor: not-allowed;
}
`;function Ne(e){return d`<input
		class="office-range-control"
		type="range"
		aria-label=${e.label}
		aria-valuetext=${e.valueText}
		min=${e.min}
		max=${e.max}
		step=${e.step??1}
		.value=${String(e.value)}
		?disabled=${e.disabled}
		@input=${t=>{e.disabled||e.onInput(t.target.valueAsNumber)}}
		@change=${()=>{e.disabled||e.onChange()}}
	/>`}var Oe=(e,t,i)=>Math.min(i,Math.max(t,Math.round(e))),V=(e,t)=>Number.isFinite(e)?e:t,Je=class extends T{static styles=S(Xe,je);static properties={value:{type:Number,reflect:!0,noAccessor:!0},min:{type:Number},max:{type:Number},step:{type:Number},disabled:y,fit:{type:String,reflect:!0},label:{type:String},outLabel:{type:String,attribute:"out-label"},inLabel:{type:String,attribute:"in-label"},sliderLabel:{type:String,attribute:"slider-label"}};requested=100;constructor(){super(),this.min=10,this.max=400,this.step=10,this.disabled=!1,this.fit=null,this.label=null,this.outLabel=null,this.inLabel=null,this.sliderLabel=null}get value(){return Oe(this.requested,this.low,this.high)}set value(e){let t=this.value;this.requested=V(Number(e),100),this.requestUpdate("value",t)}get low(){return V(this.min,10)}get high(){return Math.max(this.low,V(this.max,400))}stepBy(e){let t=Math.max(1,V(this.step,10)),i=this.value,o=e>0?Math.floor(i/t)*t+t:Math.ceil(i/t)*t-t;this.commit(o,"change")}commit(e,t){if(b(this.disabled))return;let i=Oe(e,this.low,this.high);i===this.value&&t==="change"||(this.value=i,this.dispatchEvent(new Event("input",{bubbles:!0,composed:!0})),t==="change"&&this.dispatchEvent(new Event("change",{bubbles:!0,composed:!0})))}willUpdate(){this.setAttribute("role","group"),this.setAttribute("aria-label",this.label??"Zoom")}render(){let{value:e}=this,t=b(this.disabled),i=this.fit||"Fit",o=this.outLabel||"Zoom out",a=this.inLabel||"Zoom in";return d`
			<button
				type="button"
				aria-label=${o}
				title=${o}
				?disabled=${t||e<=this.low}
				@click=${()=>this.stepBy(-1)}
				>−</button
			>
			${Ne({label:this.sliderLabel||"Zoom",value:e,valueText:`${e}%`,min:this.low,max:this.high,disabled:t,onInput:r=>this.commit(r,"input"),onChange:()=>this.dispatchEvent(new Event("change",{bubbles:!0,composed:!0}))})}
			<button
				type="button"
				aria-label=${a}
				title=${a}
				?disabled=${t||e>=this.high}
				@click=${()=>this.stepBy(1)}
				>+</button
			>
			<output>${e}%</output>
			<button
				class="fit"
				type="button"
				aria-label=${i}
				title=${i}
				?disabled=${t}
				@click=${()=>this.fire("office-command",{command:"zoom-fit"})}
				>${x("fitPage","fit-icon")}</button
			>
		`}},Ai=$("office-ui-zoom-slider",()=>Je),et=`:host {
	display: block;
	min-width: 0;
	color: var(--office-foreground);
	font-family: var(--office-font);
	font-size: var(--office-font-size-sm);
	border-bottom: var(--office-border-width) solid var(--office-border);
}
:host([hidden]) {
	display: none;
}
summary {
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
	/* The cards look (look.ts) sets the private properties; the fallbacks are the default look. */
	min-height: var(--_office-look-heading-height, var(--office-target-size));
	padding: var(--office-space-1);
	border-radius: var(--_office-look-control-radius, var(--office-radius-sm));
	font-size: var(--_office-look-heading-size, inherit);
	cursor: pointer;
	list-style: none;
	-webkit-user-select: none;
	user-select: none;
	font-weight: var(--office-font-weight-bold);
}
summary::-webkit-details-marker {
	display: none;
}
summary:hover {
	background: var(--office-surface);
}
summary:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-border-width));
}
.chevron {
	flex: none;
	width: var(--office-icon-size-sm);
	height: var(--office-icon-size-sm);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
	transition: transform 120ms ease;
}
details[open] > summary .chevron {
	transform: rotate(90deg);
}
.label {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.badge {
	flex: none;
	padding: 0 var(--office-space-1);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
	font-weight: normal;
}
.mixed {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
	margin: 0 0 var(--office-space-2);
	padding: 0;
	list-style: none;
	font-size: var(--office-font-size-xs);
}
.mixed li {
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
}
.mixed button {
	flex: none;
	min-height: var(--office-target-size);
	padding: 0 var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-surface);
	color: inherit;
	font: inherit;
	cursor: pointer;
}
.mixed button:hover {
	background: var(--office-accent);
	color: var(--office-accent-foreground);
}
.mixed button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-border-width);
}
.body {
	padding: var(--office-space-1) var(--office-space-1) var(--office-space-3);
}
@media (prefers-reduced-motion: reduce) {
	.chevron {
		transition: none;
	}
}
@media (forced-colors: active) {
	summary:focus-visible {
		outline-color: Highlight;
	}
}

/* See theme.ts. */
@media (forced-colors: active) {
	.mixed button:hover {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,tt=class extends T{static toggleEvent="office-section-toggle";static mixedApplyEvent="office-mixed-apply";static styles=S(et);static properties={label:{type:String},open:y,mixed:y,mixedLabel:{type:String,attribute:"mixed-label"},mixedHint:{type:String,attribute:"mixed-hint"},mixedFields:{attribute:!1}};constructor(){super(),this.label="",this.open=!1,this.mixed=!1,this.mixedLabel="",this.mixedHint="",this.mixedFields=[]}focus(e){this.shadowRoot?.querySelector("summary")?.focus(e)}onToggle(e){e.preventDefault();let t=!this.open,i=this.constructor.toggleEvent;this.fire(i,{open:t},!0)&&(this.open=t)}renderMixedFields(){if(this.mixedFields.length===0)return g;let e=this.constructor.mixedApplyEvent;return d`<ul class="mixed" part="mixed-fields" aria-label=${this.mixedHint||g}>
			${this.mixedFields.map(t=>d`<li>
						<span class="label">${t.label}</span
						><span class="badge">${this.mixedLabel||"Mixed"}</span>${t.action?d`<button
										type="button"
										title=${this.mixedHint||g}
										aria-label=${`${t.label}: ${t.action}`}
										@click=${()=>this.fire(e,{id:t.id})}
									>
										${t.action}
									</button>`:g}
					</li>`)}
		</ul>`}render(){let e=this.mixed?d`<span class="badge" part="badge">${this.mixedLabel||"Mixed"}</span>`:g;return d`<details ?open=${this.open}
			><summary part="heading" @click=${t=>this.onToggle(t)}
				>${x("chevronRight","chevron",!0)}<span class="label" part="label"
					>${this.label}</span
				>${e}</summary
			><div class="body" part="body">${this.renderMixedFields()}<slot></slot></div
		></details>`}},Ei=$("office-ui-format-section",()=>tt),_=e=>e===""||typeof e=="boolean"||!Number.isFinite(Number(e))?null:Number(e);function it(e,t,i,o){let a=i.startsWith("text."),r=a?i.slice(5):i,n=/^(shadow|glow)\.(enabled|color|transparency|blur|distance|angle|radius)$/u.exec(r),s=p=>a?{op:"text",target:t,edit:{effect:p}}:{op:"effect",target:t,edit:p};if(r==="softEdge.size"&&!a){let p=_(o);return p===null||p<0||p>100?null:s(p===0?{kind:"softEdge",remove:!0}:{kind:"softEdge",radiusEmu:C(p)})}if(!n)return;let c=n[1]==="shadow"?"outerShadow":"glow",f=n[2],l=a?e.text?.effects:e.effects,u=n[1]==="shadow"?l?.shadow:l?.glow;if(f==="enabled")return s(o?se(c==="outerShadow"?{shadow:we}:{glow:$e})[0]:{kind:c,remove:!0});if(f==="color"){let p=L(String(o),u?.transparency??0);return p?s(c==="outerShadow"?{kind:c,color:p}:{kind:"glow",color:p}):null}let h=_(o);return h===null||h<0?null:f==="transparency"?h<=100?s({kind:c,transparency:h}):null:c==="glow"?f==="radius"&&h<=150?s({kind:c,radiusEmu:C(h)}):null:f==="angle"?h<=359?s({kind:c,directionAngle:Math.round(h*6e4)}):null:f==="blur"?h<=100?s({kind:c,blurRadiusEmu:C(h)}):null:f==="distance"&&h<=200?s({kind:c,distanceEmu:C(h)}):null}function ot(e,t,i,o){let a=e.threeD??{},r=String(o),n=_(o),s=/^threeD\.bevel(Top|Bottom)(Width|Height)?$/u.exec(i);if(s){let u=s[1]==="Top"?"bevelTop":"bevelBottom",h=a[u]??{type:"circle",width:6,height:6};return s[2]?n===null||n<0||n>1584?null:{op:"threeD",target:t,edit:F({[u]:{...h,[s[2]==="Width"?"width":"height"]:n}})}:{op:"threeD",target:t,edit:F({[u]:r==="none"?null:{...h,type:r}})}}if(i==="threeD.material"||i==="threeD.lighting")return{op:"threeD",target:t,edit:F({[i==="threeD.material"?"material":"lighting"]:r})};let c=/^threeD\.(depth|contour)(Color|Size)$/u.exec(i);if(!c)return null;let f=c[1]==="depth"?"depth":"contour",l=a[f]??{size:0};return c[2]==="Color"?L(r)?{op:"threeD",target:t,edit:F({[f]:{...l,color:r}})}:null:n===null||n<0||n>1584?null:{op:"threeD",target:t,edit:F({[f]:{...l,size:n}})}}function at(e,t,i,o){let a=String(o),r=_(o),n=e.text??{},s=h=>({op:"text",target:t,edit:h});if(i==="text.rotation")return o===""?s({rotation:null}):r===null||r<-90||r>90?null:s({rotation:r});if(i==="text.anchor")return["t","ctr","b"].includes(a)?s({anchor:a}):null;if(i==="text.direction")return["horz","vert","vert270","wordArtVert"].includes(a)?s({direction:a}):null;if(i==="text.fill.transparency"||i==="text.outline.transparency")return r===null||r<0||r>100?null:s(i==="text.fill.transparency"?{fillTransparency:r}:{lineTransparency:r});let c=i.startsWith("text.fill."),f=c?"text.fill.":"text.outline.",l=i.slice(f.length);if(!i.startsWith(f))return null;let u=c?n.fill:n.outline;if(l==="kind"&&a==="automatic")return s(c?{fill:null}:{line:null});if(l==="kind"&&a==="none")return s(c?{fill:{kind:"none"}}:{line:{fill:{kind:"none"}}});if(l==="color"||l==="kind"&&a==="solid"){let h=L(l==="color"?a:u?.color??"#000000",u?.transparency??0);return h?s(c?{fill:{kind:"solid",color:h}}:{line:{fill:{kind:"solid",color:h}}}):null}if(c&&l==="kind"&&a==="gradient"){let h=D(n.fill?.gradient??B(n.fill?.color));return h?s({fill:h}):null}if(c&&/^gradient(Type|Start|End|Angle)$/u.test(l)){let h=Ke(n.fill?.gradient??B(n.fill?.color),l.slice(8),o),p=h&&D(h);return p?s({fill:p}):null}return!c&&l==="width"?r===null||r<0||r>1584?null:s({line:{widthEmu:C(r)}}):null}function rt(e,t,i,o){try{if(i.startsWith("text.")&&!e.support.text||i.startsWith("threeD.")&&!e.support.threeD||/^(shadow|glow|softEdge)\./u.test(i)&&e.support.effects===!1||(i.startsWith("fill.pattern")||i==="fill.kind"&&o==="pattern")&&!e.support.pattern||/^line\.(compound|join|beginArrow|endArrow)$/u.test(i)&&e.support.lineDetails===!1)return null;let a=Ce(e.series,t,i,o);if(a!==void 0)return a;let r=it(e,t,i,o);if(r!==void 0)return r;if(i.startsWith("threeD."))return ot(e,t,i,o);if(i.startsWith("text."))return at(e,t,i,o);if(i==="fill.kind"&&o==="pattern")return{op:"pattern",target:t,edit:{}};if(i.startsWith("fill.pattern")){let n=String(o);if(i==="fill.patternPreset")return/^[A-Za-z][A-Za-z0-9]*$/u.test(n)?{op:"pattern",target:t,edit:{preset:n}}:null;let s=L(n);return s?i==="fill.patternForeground"?{op:"pattern",target:t,edit:{foreground:s}}:i==="fill.patternBackground"?{op:"pattern",target:t,edit:{background:s}}:null:null}return i==="line.width"&&o===""?{op:"lineOptions",target:t,edit:{widthEmu:null}}:i==="line.compound"?["sng","dbl","thickThin","thinThick","tri"].includes(String(o))?{op:"lineOptions",target:t,edit:{compound:String(o)}}:null:i==="line.join"?["round","bevel","miter"].includes(String(o))?{op:"lineOptions",target:t,edit:{join:{kind:String(o)}}}:null:i==="line.beginArrow"||i==="line.endArrow"?["none","arrow","triangle","stealth","diamond","oval"].includes(String(o))?{op:"lineOptions",target:t,edit:i==="line.beginArrow"?{headEnd:{type:String(o)}}:{tailEnd:{type:String(o)}}}:null:i==="series.axis"?t.kind==="series"&&e.support.secondaryAxis&&["primary","secondary"].includes(String(o))?{op:"secondaryAxis",seriesIndex:t.seriesIndex,secondary:o==="secondary"}:null:void 0}catch{return null}}var N=e=>{if(e===""||typeof e=="boolean")return null;let t=typeof e=="number"?e:Number(e);return Number.isFinite(t)?t:null};function M(e,t=0){return L(e,t)}function Z(e){return D(e)}function B(e="#4472C4"){return{type:"linear",angle:90,stops:[{color:e,position:0},{color:"#FFFFFF",position:100}]}}var st=/^(fill|line)\.gradient(Type|Start|End|Angle)$/u;function Ke(e,t,i){let o=e.stops.map(a=>({...a}));switch(t){case"Type":return i==="linear"||i==="radial"?{...e,type:i,stops:o}:null;case"Start":case"End":{let a=t==="Start"?o[0]:o[o.length-1];return!a||!M(String(i))?null:(a.color=String(i),{...e,stops:o})}default:{let a=N(i);return a===null?null:{...e,stops:o,angle:(a%360+360)%360}}}}function nt(e,t,i,o){let a=N(o),r=String(o),n=st.exec(i);if(n){let s=n[1]==="fill"?e.fill:e.line,c=Ke(s.gradient??B(s.color),n[2],o),f=c&&Z(c);return f?n[1]==="fill"?{op:"fill",target:t,fill:f}:{op:"line",target:t,line:{fill:f},merge:!0}:null}switch(i){case"fill.kind":{if(r==="none")return{op:"fill",target:t,fill:{kind:"none"}};if(r==="automatic")return{op:"fill",target:t,fill:void 0};if(r==="solid"){let s=M(e.fill.color??"#4472C4",e.fill.transparency);return s&&{op:"fill",target:t,fill:{kind:"solid",color:s}}}if(r==="gradient"){let s=Z(e.fill.gradient??B(e.fill.color));return s&&{op:"fill",target:t,fill:s}}return r==="picture"?!e.support.picture||e.fill.kind==="picture"?null:{op:"picture",target:t,edit:{src:Ee,tile:!0}}:null}case"fill.picture":return e.support.picture&&r.startsWith("data:image/")?{op:"picture",target:t,edit:{src:r,tile:!!e.fill.picture?.tile}}:null;case"fill.pictureTile":return e.support.picture&&e.fill.kind==="picture"?{op:"picture",target:t,edit:{tile:!!o}}:null;case"fill.pictureTransparency":return!e.support.picture||e.fill.kind!=="picture"||a===null||a<0||a>100?null:{op:"picture",target:t,edit:{transparency:a}};case"fill.color":{let s=M(r,e.fill.transparency);return s&&{op:"fill",target:t,fill:{kind:"solid",color:s}}}case"fill.transparency":case"line.transparency":return a===null||a<0||a>100?null:{op:"transparency",target:t,paint:i==="fill.transparency"?"fill":"line",percent:a};case"line.kind":{if(r==="none")return{op:"line",target:t,line:{fill:{kind:"none"}},merge:!0};if(r==="automatic")return{op:"line",target:t,line:void 0};if(r==="solid"){let s=M(e.line.color??"#000000",e.line.transparency);return s&&{op:"line",target:t,line:{fill:{kind:"solid",color:s}},merge:!0}}if(r==="gradient"){let s=Z(e.line.gradient??B(e.line.color));return s&&{op:"line",target:t,line:{fill:s},merge:!0}}return null}case"line.color":{let s=M(r,e.line.transparency);return s&&{op:"line",target:t,line:{fill:{kind:"solid",color:s}},merge:!0}}case"line.width":return a===null||a<0||a>1584?null:{op:"line",target:t,line:{widthEmu:Math.round(a*12700)},merge:!0};case"line.dash":return{op:"line",target:t,line:{dash:r},merge:!0};case"line.cap":return{op:"line",target:t,line:{cap:r},merge:!0};default:return null}}var lt=new Set(["hundreds","thousands","tenThousands","hundredThousands","millions","tenMillions","hundredMillions","billions","trillions"]),U=(e,t)=>{let i={};return i[e]=t,i};function ct(e,t){let i=N(t),o=String(t);switch(e){case"axis.title":return{title:o};case"axis.numberFormatSourceLinked":return{numberFormatSourceLinked:!!t};case"axis.baseTimeUnit":case"axis.majorTimeUnit":case"axis.minorTimeUnit":{let a=e.slice(5);return o===""?{[a]:null}:["days","months","years"].includes(o)?{[a]:o}:null}case"axis.min":case"axis.max":{let a=e==="axis.min"?"min":"max";return t===""?U(a,null):i===null?null:U(a,i)}case"axis.majorUnit":case"axis.minorUnit":{let a=e==="axis.majorUnit"?"majorUnit":"minorUnit";return t===""?U(a,null):i===null||i<=0?null:U(a,i)}case"axis.crosses":return o==="autoZero"||o==="min"||o==="max"?{crosses:o}:o==="value"?{crosses:0}:null;case"axis.crossesAt":return i===null?null:{crosses:i};case"axis.displayUnits":return o==="none"?{displayUnits:null}:lt.has(o)?{displayUnits:o}:null;case"axis.logScale":return{logBase:t?10:null};case"axis.logBase":return i===null||i<2||i>1e3?null:{logBase:i};case"axis.reverseOrder":return{reverse:!!t};case"axis.majorTickMark":case"axis.minorTickMark":return o==="none"||o==="in"||o==="out"||o==="cross"?U(e==="axis.majorTickMark"?"majorTickMark":"minorTickMark",o):null;case"axis.tickLabelPosition":return o==="nextTo"||o==="high"||o==="low"||o==="none"?{tickLabelPosition:o}:null;case"axis.numberFormat":return{numberFormat:o.trim()};default:return null}}var dt={"labels.showSeriesName":"showSeriesName","labels.showCategory":"showCategoryName","labels.showValue":"showValue","labels.showPercent":"showPercent","labels.showLegendKey":"showLegendKey"},ft={"series.gapWidth":["gapWidth",0,500],"series.overlap":["overlap",-100,100],"series.firstSliceAngle":["firstSliceAngle",0,360],"series.holeSize":["holeSize",10,90]};function ut(e,t,i,o){let a=rt(e,t,i,o);if(a!==void 0)return a;if(i.startsWith("fill.")||i.startsWith("line."))return nt(e,t,i,o);if(i.startsWith("axis.")){if(t.kind!=="axis")return null;let n=ct(i,o);return n&&{op:"axis",axisIndex:t.axisIndex,edit:n}}if(i==="legend.position")return["t","b","l","r","tr"].includes(String(o))?{op:"legend",edit:{position:String(o)}}:null;if(i==="legend.noOverlap")return{op:"legend",edit:{overlay:!o}};if(i.startsWith("labels.")&&t.kind==="dataLabels"){let n=t.seriesIndex,s=n===void 0?{}:{seriesIndex:n},c=dt[i];if(c){let f={};return f[c]=!!o,{op:"dataLabels",...s,edit:f}}return i==="labels.position"&&o!==""?{op:"dataLabels",...s,edit:{position:String(o)}}:null}let r=ft[i];if(r&&t.kind==="series"){let n=N(o),[s,c,f]=r;if(n===null||!Number.isInteger(n)||n<c||n>f)return null;let l={};return l[s]=n,{op:"groupOptions",seriesIndex:t.seriesIndex,edit:l}}return null}var Ue=e=>Math.round((1-e)*100),Ie=e=>e.element.replace(/Chart$/u,"");function ht(e,t,i,o,a){let r=t?.group;if(!t||!r)return;let n={chartType:Ie(r)};for(let s of["overlap","gapWidth","firstSliceAngle","holeSize"])r[s]!==void 0&&(n[s]=r[s]);if(o&&I(e,i)&&(n.secondaryAxis=fe(e,i)),o&&ce(e,i)&&(n.marker={...t.series.marker}),o&&le(e,i)){let s=t.series.trendlines??[],c=(t.series.errorBars??[]).filter(u=>(u.direction??"y")==="y"),f=t.series.values??t.series.yValues,l=ue(e);n.analysis={multipleTrendlines:s.length>1,multipleErrorBars:c.length>1,trendlines:structuredClone(s),pointCount:Math.max(1,f?.cache?.pointCount??f?.cache?.points.length??1),resolveRange:a?u=>a(u)??l(u):l,...a?{workbookRanges:!0}:{},...s[0]?{trendline:structuredClone(s[0])}:{},...c[0]?{errorBars:structuredClone(c[0])}:{}}}return n}function Me(e,t){let i={shadow:null,glow:null,softEdge:0};for(let o of e?.effects??[])if(o.kind==="outerShadow"){let a=o.color&&t(o.color);i.shadow={color:a?.hex??"#000000",transparency:Ue(a?.alpha??1),blur:(o.blurRadiusEmu??0)/12700,distance:(o.distanceEmu??0)/12700,angle:(o.directionAngle??0)/6e4}}else if(o.kind==="glow"){let a=o.color&&t(o.color);i.glow={color:a?.hex??"#4472C4",transparency:Ue(a?.alpha??1),radius:(o.radiusEmu??0)/12700}}else o.kind==="softEdge"&&(i.softEdge=(o.radiusEmu??0)/12700);return i}function pt(e,t,i){let o=de(e,t),a=c=>c?i(c)?.hex:void 0,r={};o.bevelTop&&(r.bevelTop={type:o.bevelTop.preset,width:o.bevelTop.widthEmu/12700,height:o.bevelTop.heightEmu/12700}),o.bevelBottom&&(r.bevelBottom={type:o.bevelBottom.preset,width:o.bevelBottom.widthEmu/12700,height:o.bevelBottom.heightEmu/12700});let n=a(o.depthColor),s=a(o.contourColor);return r.depth={size:(o.depthEmu??0)/12700,...n?{color:n}:{}},r.contour={size:(o.contourWidthEmu??0)/12700,...s?{color:s}:{}},o.material!==void 0&&(r.material=o.material),o.lighting!==void 0&&(r.lighting=o.lighting),r}function bt(e,t,i,o,a,r){let n={effects:Me(re(e,t),i)};if(r&&(n.threeD=pt(e,t,i)),K(t)){let s=ne(e,t),c=o(s.fill??void 0),f=a(s.line??void 0),l={fill:{...c,kind:c.kind==="picture"||c.kind==="pattern"?"automatic":c.kind},outline:{...f,kind:f.kind==="gradient"?"automatic":f.kind},effects:Me(s.effects,i)};s.rotation!==void 0&&(l.rotation=s.rotation),s.direction!==void 0&&(l.direction=s.direction),s.anchor!==void 0&&(l.anchor=s.anchor),n.text=l}return n}var mt=(e,t)=>{if(e.position)return e.position==="l"||e.position==="r";let i=t.plotArea.groups.some(o=>o.barDirection==="bar");return e.kind==="val"?!i:i},gt=(e,t)=>e?.tx?.text||e?.tx?.value||`Series ${t+1}`;function vt(e){let t=[{kind:"chartArea"}];return e.title&&t.push({kind:"title"}),e.plotArea.axes.forEach((i,o)=>{i.deleted||(t.push({kind:"axis",axisIndex:o}),i.majorGridlines&&t.push({kind:"majorGridlines",axisIndex:o}),i.minorGridlines&&t.push({kind:"minorGridlines",axisIndex:o}))}),e.legend&&t.push({kind:"legend"}),t.push({kind:"plotArea"}),e.plotArea.groups.some(i=>i.dataLabels&&!i.dataLabels.deleted)&&t.push({kind:"dataLabels"}),R(e).forEach((i,o)=>{t.push({kind:"series",seriesIndex:o},{kind:"dataLabels",seriesIndex:o})}),t}function yt(e){let t=R(e);return{axis:i=>{let o=e.plotArea.axes[i];if(!o)return;let a=e.plotArea.axes.slice(0,i).some(r=>r.kind===o.kind);return{kind:o.kind,vertical:mt(o,e),secondary:a}},seriesName:i=>gt(t[i]?.series,i)}}var kt=e=>Ae(vt(e),yt(e)),xt=e=>Math.round((1-e)*100);function J(e,t,i){switch(e?.kind){case"none":return{kind:"none"};case"solid":{let o=t(e.color);return o?{kind:"solid",color:o.hex,transparency:xt(o.alpha)}:{kind:"solid"}}case"gradient":return{kind:"gradient",gradient:te(e,t)};case"pattern":return{kind:"pattern",pattern:{preset:e.preset,foreground:e.foreground?t(e.foreground)?.hex??"#000000":"#000000",background:e.background?t(e.background)?.hex??"#FFFFFF":"#FFFFFF"}};case"picture":{let o=e.effects?.find(r=>r.kind==="alphaModFix"),a=e.relId?i?.[e.relId]:void 0;return{kind:"picture",picture:{...e.relId?{relId:e.relId}:{},...a?{src:a}:{},tile:!!e.layout?.tile,transparency:o?.kind==="alphaModFix"?Math.round((1-o.amount)*100):0}}}default:return{kind:"automatic"}}}function Be(e,t){let i=J(e?.fill,t);return{kind:i.kind==="pattern"||i.kind==="picture"?"automatic":i.kind,...i.color===void 0?{}:{color:i.color},...i.transparency===void 0?{}:{transparency:i.transparency},...i.gradient===void 0?{}:{gradient:i.gradient},...e?.widthEmu===void 0?{}:{width:Math.round(e.widthEmu/12700*100)/100},...e?.dash===void 0?{}:{dash:e.dash},...e?.cap===void 0?{}:{cap:e.cap},...e?.compound===void 0?{}:{compound:e.compound},...e?.join===void 0?{}:{join:e.join.kind},...e?.headEnd?.type===void 0?{}:{beginArrow:e.headEnd.type},...e?.tailEnd?.type===void 0?{}:{endArrow:e.tailEnd.type}}}function wt(e,t=!1){let i={kind:e.kind,reverse:e.scaling.orientation==="maxMin",logScale:e.scaling.logBase!==void 0,numberFormat:e.numberFormat&&!e.numberFormat.sourceLinked?e.numberFormat.formatCode:""},o=(a,r)=>{r!==void 0&&(i[a]=r)};return o("min",e.scaling.min),o("max",e.scaling.max),o("logBase",e.scaling.logBase),o("majorUnit",e.majorUnit),o("minorUnit",e.minorUnit),o("crosses",e.crosses),o("crossesAt",e.crossesAt),o("displayUnits",e.displayUnits?.builtInUnit),o("majorTickMark",e.majorTickMark),o("minorTickMark",e.minorTickMark),o("tickLabelPosition",e.tickLabelPosition),t&&(i.title=e.title?.text??"",e.numberFormat&&(i.numberFormatSourceLinked=e.numberFormat.sourceLinked??!0),e.kind==="date"&&(i.timeUnitsEditable=!0,o("baseTimeUnit",e.baseTimeUnit),o("majorTimeUnit",e.majorTimeUnit),o("minorTimeUnit",e.minorTimeUnit))),i}function $t(e,t={}){let i=c=>{let f=ge(c,t.theme);return f&&{hex:f.hex,alpha:f.alpha}},o=R(e),a=t.advanced!==!1,r=c=>ht(e,o[c],c,a,t.resolveRange),n=c=>{let f=c.kind==="axis"||c.kind==="majorGridlines"||c.kind==="minorGridlines"||c.kind==="series"&&o[c.seriesIndex]!==void 0&&oe(o[c.seriesIndex].group),l;try{l=ae(e,c)}catch{l=void 0}return{...c.kind==="series"&&r(c.seriesIndex)?{series:r(c.seriesIndex)}:{},...a?bt(e,c,i,u=>J(u,i,e.pictureSources),u=>Be(u,i),!f):{},support:{fill:!f,gradient:!0,pattern:a&&!f,picture:a&&!f&&t.pictures===!0,threeD:a&&!f,text:a&&K(c),lineDetails:a,effects:a,secondaryAxis:c.kind==="series"&&a&&I(e,c.seriesIndex)},fill:J(l?.fill,i,e.pictureSources),line:Be(l?.line,i)}},s=c=>{let f=c===void 0?void 0:o[c];if(c!==void 0&&!f)return;let l=f?.group??e.plotArea.groups[0],u=l?.dataLabels,h=f?.series.dataLabels,p=w=>h?.[w]??u?.[w],k={seriesScoped:f!==void 0},m=(w,H)=>{H!==void 0&&(k[w]=H)};m("chartType",l&&Ie(l)),m("showSeriesName",p("showSeriesName")),m("showCategory",p("showCategoryName")),m("showValue",p("showValue")),m("showPercent",p("showPercent")),m("showLegendKey",p("showLegendKey")),m("position",p("position"));let ee=f?[f.group]:e.plotArea.groups.filter(w=>w.kind!=="surface");return ee.length>0&&(k.positions=ee.map(w=>ie(w.element,w.grouping)).reduce((w,H)=>w.filter(Ge=>H.includes(Ge)))),k};return{targets:kt(e),textOptions:a,patternPresets:["pct5","pct10","pct25","pct50","horz","vert","ltHorz","cross","diagCross"].map(c=>({value:c,label:{key:`chartFormat.pattern.${c}`,fallback:c}})),element:n,seriesOptions:r,axisOptions:c=>{let f=e.plotArea.axes[c];return f&&wt(f,a)},legendOptions:()=>e.legend&&{...e.legend.position===void 0?{}:{position:e.legend.position},overlay:e.legend.overlay??!1},labelOptions:s}}var P,He,St=e=>P?.[e]??Q;function Tt(){return P?Promise.resolve():He??=import("./JCYWMDFU.js").then(e=>{P=e.CHART_FORMAT_STRINGS},e=>{throw He=void 0,e})}function zt(e,t){!P&&e!=="en"&&Tt().then(t,()=>{})}var We=e=>he(e,ye,"en");function Y(e,t){let i=We(e);return(o,a,r)=>{let n=t?.(o,a,r);return n&&n!==o?n:St(i)[o]??Q[o]??o}}var At=`:host {
	display: block;
	box-sizing: border-box;
	min-width: 0;
	min-height: 0;
	color: var(--office-foreground);
	background: var(--office-background);
	font-family: var(--office-font);
	font-size: var(--office-font-size-sm);
	line-height: var(--office-line-height);
}
:host([hidden]) {
	display: none;
}
* {
	box-sizing: border-box;
}
.panel {
	display: flex;
	flex-direction: column;
	height: 100%;
	min-height: 0;
}
header {
	display: flex;
	flex: none;
	align-items: center;
	justify-content: space-between;
	gap: var(--office-space-2);
	padding: var(--office-space-2-5) var(--office-space-2-5) var(--office-space-1-5);
}
h3 {
	margin: 0;
	font-size: var(--office-font-size-md);
	font-weight: var(--office-font-weight-bold);
}
.options-row {
	display: flex;
	flex: none;
	align-items: end;
	gap: var(--office-space-1-5);
	padding: 0 var(--office-space-2-5) var(--office-space-1-5);
}
.picker {
	flex: 1;
	min-width: 0;
}
.picker > span,
.caption {
	display: block;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}
.picker > span {
	margin-bottom: var(--office-space-1);
}
.tabs {
	display: flex;
	flex: none;
	gap: var(--office-space-px);
	padding: 0 var(--office-space-2-5);
	overflow-x: auto;
	border-bottom: var(--office-border-width) solid var(--office-border);
}
.tabs button {
	padding: var(--office-space-1-5) var(--office-space-2);
	border: 0;
	border-bottom: var(--office-border-width-thick) solid transparent;
	border-radius: 0;
	background: transparent;
	white-space: nowrap;
}
.tabs button[aria-selected='true'] {
	border-bottom-color: var(--office-accent);
	font-weight: var(--office-font-weight-bold);
}
.content {
	display: grid;
	flex: 1;
	align-content: start;
	gap: var(--office-space-1);
	min-height: 0;
	padding: var(--office-space-1-5) var(--office-space-2-5) var(--office-space-3);
	overflow-y: auto;
}
section {
	padding-bottom: var(--office-space-1-5);
	border-bottom: var(--office-border-width) solid var(--office-border);
}
.section-toggle {
	display: flex;
	align-items: center;
	gap: var(--office-space-1-5);
	width: 100%;
	padding: var(--office-space-1-5) 0;
	border: 0;
	background: transparent;
	font-weight: var(--office-font-weight-bold);
	text-align: left;
}
.section-toggle::before {
	content: '';
	width: 0;
	height: 0;
	border-top: var(--office-space-1) solid transparent;
	border-bottom: var(--office-space-1) solid transparent;
	border-left: var(--office-space-1-5) solid currentColor;
	transition: transform 0.12s;
}
.section-toggle[aria-expanded='true']::before {
	transform: rotate(90deg);
}
.fields {
	display: grid;
	gap: var(--office-space-1-5);
	padding: var(--office-space-px) 0 var(--office-space-1) var(--office-space-3);
}
.fields[hidden] {
	display: none;
}
.radio-group {
	display: grid;
	gap: var(--office-space-1);
	margin: 0;
	padding: 0;
	border: 0;
}
.radio-group legend {
	position: absolute;
	width: var(--office-space-px);
	height: var(--office-space-px);
	overflow: hidden;
	clip: rect(0 0 0 0);
}
.choice,
.field-checkbox {
	display: flex;
	align-items: center;
	gap: var(--office-space-1-5);
}
.choice .caption,
.field-checkbox .caption {
	color: inherit;
	font-size: var(--office-font-size-sm);
}
.field {
	display: grid;
	grid-template-columns: 1fr minmax(0, calc(var(--office-space-6) * 4 + var(--office-space-4))) auto;
	align-items: center;
	gap: var(--office-space-1-5);
}
.field-checkbox {
	display: flex;
}
.unit {
	min-width: var(--office-space-3-5);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}
.slider {
	display: grid;
	padding-right: var(--office-space-5);
}
.slider input {
	width: 100%;
}
select,
input[type='number'],
input[type='text'] {
	display: block;
	width: 100%;
	min-height: var(--office-input-height);
	padding: var(--office-space-1) var(--office-space-1-5);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-surface);
	color: inherit;
	font: inherit;
}
input[type='color'] {
	justify-self: start;
	width: calc(var(--office-space-5) * 2 + var(--office-space-1));
	height: var(--office-input-height);
	padding: 0;
	border: var(--office-border-width) solid var(--office-border);
	background: transparent;
}
button {
	padding: var(--office-space-1) var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-surface);
	color: inherit;
	font: inherit;
	cursor: pointer;
}
button:hover:not(:disabled) {
	background: var(--office-selected);
}
button:disabled,
input:disabled,
select:disabled {
	opacity: 0.5;
	cursor: default;
}
.text-options[aria-pressed='true'] {
	border-color: var(--office-accent);
	background: var(--office-selected);
}
.file-button {
	justify-self: start;
}
.close {
	min-width: var(--office-target-size);
	min-height: var(--office-target-size);
	border: 0;
	background: transparent;
	font-size: var(--office-font-size-xl);
	line-height: 1;
}
.note {
	margin: var(--office-space-px) 0 0;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}
button:focus-visible,
input:focus-visible,
select:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
@media (pointer: coarse), (max-width: 767px) {
	select,
	input[type='number'],
	input[type='text'],
	.close,
	.tabs button {
		min-height: var(--office-target-size-touch);
	}
	.choice,
	.field-checkbox {
		min-height: var(--office-control-height-lg);
	}
}
@media (forced-colors: active) {
	section,
	button,
	input,
	select {
		border-color: CanvasText;
	}
	.tabs button[aria-selected='true'] {
		border-bottom-color: Highlight;
	}
}

/* Forced colours: selected, current and pressed states keep a system highlight. */
@media (forced-colors: active) {
	.text-options[aria-pressed='true'] {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,j=e=>d`<span class="caption">${e}</span>`;function Et(e,t){return e.kind==="checkbox"?!!t.checked:e.kind==="number"?t.value.trim()===""?"":Number(t.value):t.value}function Ct(e,t){let i=A(t.tags.radio);return d`<fieldset class="radio-group" data-chart-format-field=${e.id}
		><legend>${t.tr(e.label)}</legend>${e.choices.map(o=>d`<label class="choice" title=${o.hint?t.tr(o.hint):g}
					>${E`<${i}
					name=${`cfp-${e.id}`}
					.value=${o.value}
					data-chart-format-choice=${o.value}
					.checked=${q(o.value===e.value)}
					?disabled=${t.locked||!!o.disabled||!!e.disabled}
					@change=${a=>{a.currentTarget.checked&&t.change(e.id,o.value)}}
				></${i}>`}${j(t.tr(o.label))}</label
				>`)}</fieldset
	>`}function Lt(e,t){let i=o=>{let a=o.currentTarget,r=a.files?.[0];if(!r)return;let n=new FileReader;n.addEventListener("load",()=>{typeof n.result=="string"&&t.change(e.id,n.result)}),n.readAsDataURL(r),a.value=""};return d`<div
		class="field field-file"
		data-chart-format-field=${e.id}
		data-chart-format-file-set=${String(e.value)}
		>${j(t.tr(e.label))}<button
			type="button"
			class="file-button"
			?disabled=${t.locked||!!e.disabled}
			@click=${o=>o.currentTarget.nextElementSibling?.click()}
			>${t.tr(e.button)}</button
		><input type="file" accept=${e.accept} hidden @change=${i}
	/></div>`}function Re(e,t,i){let o=t.locked||!!e.disabled,a=n=>t.change(e.id,Et(e,n.currentTarget));if(e.kind==="select"){let n=A(t.tags.select);return E`<${n}
			aria-label=${i}
			data-value=${e.value}
			?disabled=${o}
			@change=${a}
		>${e.choices.map(s=>d`<option
					value=${s.value}
					.selected=${q(s.value===e.value)}
					?disabled=${!!s.disabled}
					>${t.tr(s.label)}</option
				>`)}</${n}>`}if(e.kind==="checkbox"){let n=A(t.tags.checkbox);return E`<${n}
			aria-label=${i}
			.checked=${q(e.value)}
			?disabled=${o}
			@change=${a}
		></${n}>`}let r=e.kind==="number"?e:void 0;return d`<input
		type=${e.kind==="color"?"color":r?"number":"text"}
		aria-label=${i}
		data-value=${String(e.value)}
		min=${r?.min??g}
		max=${r?.max??g}
		step=${r?r.step??"any":g}
		placeholder=${r?.auto?t.autoLabel:g}
		inputmode=${r?"decimal":g}
		?disabled=${o}
		@change=${a}
	/>`}function Ft(e,t,i){let o=e.value===""?e.min??0:e.value,a=o;return d`<div class="slider" data-chart-format-slider=${e.id}
		>${Ne({label:i,value:o,valueText:`${o}${e.unit??""}`,min:e.min??0,max:e.max??100,...e.step===void 0?{}:{step:e.step},disabled:t.locked||!!e.disabled,onInput:r=>{a=r,t.preview(e.id,r,`${r}${e.unit??""}`)},onChange:()=>t.change(e.id,a)})}</div
	>`}function qt(e,t){if(e.kind==="radio")return Ct(e,t);if(e.kind==="file")return Lt(e,t);let i=t.tr(e.label),o=e.hint?t.tr(e.hint):g;if(e.kind==="checkbox")return d`<label
			class="field field-checkbox"
			data-chart-format-field=${e.id}
			title=${o}
			>${Re(e,t,i)}${j(i)}</label
		>`;let a=e.kind==="number"&&e.unit?d`<span class="unit">${e.unit}</span>`:g;return d`<label
			class="field field-${e.kind}"
			data-chart-format-field=${e.id}
			title=${o}
			>${j(i)}${Re(e,t,i)}${a}</label
		>${e.kind==="number"&&e.slider?Ft(e,t,i):g}`}var De=e=>e,Ot=class extends T{static editEvent="office-chart-format-edit";static targetEvent="office-chart-format-target";static closeEvent="office-chart-format-close";static controlTags={select:"select",radio:"office-ui-radio",checkbox:"office-ui-checkbox"};static styles=S(je,At);static properties={disabled:y};static replayed=["source","pictures","chartSpace","theme","target","translateLabel","locale"];sourceValue;spaceValue;themeValue;picturesValue=!1;targetValue="chartArea";translator=De;localeValue="en";captions=Y("en");paneTab="fillLine";paneMode="chart";collapsed=new Set;forceSync=!1;hostLabel="";synced=new WeakMap;constructor(){super(),this.disabled=!1}connectedCallback(){let e=this;for(let t of this.constructor.replayed){if(!Object.prototype.hasOwnProperty.call(this,t))continue;let i=e[t];delete e[t],e[t]=i}super.connectedCallback()}get source(){return this.sourceValue}set source(e){this.sourceValue=e,this.spaceValue=void 0,this.requestUpdate("source")}get chartSpace(){return this.spaceValue}set chartSpace(e){this.spaceValue=e,this.sourceValue=e&&$t(e,this.themeOptions()),this.requestUpdate("chartSpace")}get pictures(){return this.picturesValue}set pictures(e){this.picturesValue=!!e,this.spaceValue&&(this.chartSpace=this.spaceValue)}get theme(){return this.themeValue}set theme(e){this.themeValue=e,this.spaceValue&&(this.chartSpace=this.spaceValue)}get target(){return this.targetValue}set target(e){this.targetValue=e||"chartArea",this.requestUpdate("target")}get translateLabel(){return this.translator}set translateLabel(e){this.translator=e??De,this.captions=Y(this.localeValue,this.translator),this.requestUpdate("translateLabel")}get locale(){return this.localeValue}set locale(e){this.localeValue=e||"en",this.captions=Y(this.localeValue,this.translator),zt(We(this.localeValue),()=>this.requestUpdate()),this.requestUpdate("locale")}themeOptions(){return{...this.themeValue?{theme:this.themeValue}:{},...this.picturesValue?{pictures:!0}:{}}}statics(){return this.constructor}tr=e=>xe(e,(t,i,o)=>this.captions(t,i,o));label(e,t){return this.tr({key:`chartFormat.${e}`,fallback:t})}model(){let e=this.sourceValue;return e&&Le(e,this.targetValue,this.paneTab,this.paneMode)}edit(e,t){let i=this.sourceValue,o=this.model();if(this.disabled||!i||!o){this.refreshValues();return}let a=i.element(o.target);this.commit({target:o.targetKey,field:e,value:t,intent:ut(a,o.target,e,t)}),this.refreshValues()}commit(e){O(this,this.statics().editEvent,e)}refreshValues(){this.forceSync=!0,this.requestUpdate()}pickTarget(e){this.targetValue=e,this.requestUpdate("target"),O(this,this.statics().targetEvent,{target:e})}requestClose(){O(this,this.statics().closeEvent,void 0)}toggleText(){this.paneMode=this.paneMode==="text"?"chart":"text",this.paneTab=this.paneMode==="text"?"textFill":"fillLine",this.requestUpdate()}onKey=e=>{e.stopPropagation(),e.key==="Escape"&&!e.defaultPrevented&&(e.preventDefault(),this.requestClose())};preview=(e,t,i)=>{let o=CSS.escape(e),a=this.renderRoot.querySelector(`[data-chart-format-field="${o}"] input`);a&&(a.value=String(t)),this.renderRoot.querySelector(`[data-chart-format-slider="${o}"] input`)?.setAttribute("aria-valuetext",i)};section(e,t){let i=!this.collapsed.has(e.id),o=()=>{i?this.collapsed.add(e.id):this.collapsed.delete(e.id),this.requestUpdate()},a=e.slot?d`<slot name=${e.slot}></slot>`:d`${z(e.fields,r=>r.id,r=>qt(r,t))}${e.note?d`<p class="note">${this.tr(e.note)}</p>`:g}`;return d`<section data-chart-format-section=${e.id}
			><button type="button" class="section-toggle" aria-expanded=${String(i)} @click=${o}
				>${this.tr(e.title)}</button
			><div class="fields" ?hidden=${!i}>${a}</div></section
		>`}render(){let e=this.model(),t=this.label("close","Close"),i=d`<header
			><h3>${e?this.tr(e.title):""}</h3
			><button
				type="button"
				class="close"
				data-chart-format-close
				aria-label=${t}
				title=${t}
				@click=${()=>this.requestClose()}
				>×</button
			></header
		>`;if(!e)return this.hostLabel="",d`<div class="panel">${i}</div>`;this.paneTab=e.activeTab,this.paneMode=e.mode;let o=this.tr(e.title);this.hostLabel=o;let a=this.statics().controlTags,r=this.tr(e.picker),n=A(a.select),s={tags:a,tr:this.tr,change:(l,u)=>this.edit(l,u),preview:this.preview,locked:this.disabled,autoLabel:this.label("automatic","Auto")},c=this.sourceValue?.textOptions===!1?g:d`<button
						type="button"
						class="text-options"
						data-chart-format-text-options
						aria-pressed=${String(e.mode==="text")}
						title=${e.textOptions?this.label("textOptionsHint","Fill, outline, effects and text box of the text"):this.label("textOptionsNone","This element has no text")}
						?disabled=${this.disabled||!e.textOptions}
						@click=${()=>this.toggleText()}
						>${this.label("textOptions","Text Options")}</button
					>`,f=e.tabs.length?d`<div class="tabs" role="tablist" aria-label=${this.label("tabs","Format categories")}
					>${e.tabs.map(l=>d`<button
								type="button"
								role="tab"
								data-chart-format-tab=${l.id}
								aria-selected=${String(l.id===e.activeTab)}
								tabindex=${l.id===e.activeTab?0:-1}
								@click=${()=>{this.paneTab=l.id,this.requestUpdate()}}
								>${this.tr(l.label)}</button
							>`)}</div
				>`:g;return d`<div
			class="panel"
			data-chart-format-pane
			data-chart-format-mode=${e.mode}
			data-chart-format-target-key=${e.targetKey}
			@keydown=${this.onKey}
			>${i}<div class="options-row"
				><label class="picker"
					><span>${r}</span>${E`<${n}
						data-chart-format-target
						aria-label=${r}
						data-value=${e.targetKey}
						?disabled=${this.disabled}
						@change=${l=>this.pickTarget(l.currentTarget.value)}
					>${e.targets.map(l=>d`<option value=${l.key} .selected=${q(l.key===e.targetKey)}
								>${this.tr(l.label)}</option
							>`)}</${n}>`}</label
				>${c}</div
			>${f}<div class="content" role="tabpanel"
				>${z(e.sections,l=>l.id,l=>this.section(l,s))}</div
			></div
		>`}updated(e){super.updated(e),this.setAttribute("role","complementary"),this.hostLabel?this.setAttribute("aria-label",this.hostLabel):this.removeAttribute("aria-label");let t=this.forceSync;this.forceSync=!1;for(let i of this.renderRoot.querySelectorAll("[data-value]")){let o=i.dataset.value??"",a=i.matches(":focus, :focus-within")&&i.value!==(this.synced.get(i)??o);i.value!==o&&(t||!a)&&(i.value=o),this.synced.set(i,o)}}},Ci=$("office-ui-chart-format-pane",()=>Ot,[Te,ke]),Ut="(max-height: 500px)";function Mt(e,t){return t??e}var Bt=class{controller;ribbon;load;constructor(e,t=()=>import("./NY436MNV.js")){this.ribbon=e,this.load=t}ensure(){if(this.controller||!this.ribbon.hasAttribute("overflow-label"))return;let e=this.controller=new AbortController,{signal:t}=e;this.load().then(({wireRibbonTabCue:i})=>{t.aborted||t.addEventListener("abort",i(this.ribbon),{once:!0})},()=>{this.controller===e&&(this.controller=void 0)})}stop(){this.controller?.abort(),this.controller=void 0}};function Ht(e){return e.map(t=>({id:t.id,label:t.label,contextual:t.contextual===!0,...t.keytip?{keytip:t.keytip}:{},...t.title?{title:t.title}:{}}))}function Rt(e){return e.map(t=>{let i=t.dataset.ribbonTab;return t.setAttribute("role","tabpanel"),t.setAttribute("aria-label",t.dataset.label??i),{id:i,label:t.dataset.label??i,contextual:t.dataset.contextual!==void 0,...t.dataset.tabKeytip?{keytip:t.dataset.tabKeytip,...t.id?{keytipPanel:t.id}:{}}:{}}})}function Dt(e,t,i){if(i==="Home")return e[0];if(i==="End")return e.at(-1);let o={ArrowRight:1,ArrowLeft:-1}[i];return o?e[(t+o+e.length)%e.length]:void 0}function Vt(e){let t=e?.parentElement;if(!e||!t||t.scrollWidth<=t.clientWidth)return;let i=e.getBoundingClientRect(),o=t.getBoundingClientRect();i.left<o.left?t.scrollLeft-=o.left-i.left:i.right>o.right&&(t.scrollLeft+=i.right-o.right)}var _t=`:host {
	display: block;
	min-width: 0;
}
.head {
	display: flex;
	align-items: stretch;
	min-width: 0;
	border-bottom: var(--office-border-width) solid var(--office-border);
}
.file {
	flex: none;
	min-height: var(--office-ribbon-tab-height);
	margin: 0 var(--office-space-1) 0 0;
	padding: var(--office-space-1-5) var(--office-space-4);
	border: 0;
	border-radius: 0;
	background: var(--office-accent);
	color: var(--office-accent-foreground);
	font: inherit;
	font-size: var(--office-font-size);
	cursor: pointer;
}
.file:hover {
	background: var(--office-accent-hover);
}
.file[hidden] {
	display: none;
}
[role='tablist'] {
	display: flex;
	flex: 0 1 auto;
	align-items: stretch;
	min-width: 0;
	overflow-x: auto;
	scrollbar-width: none;
	scroll-snap-type: x proximity;
	scroll-padding-inline: var(--office-space-4);
	overscroll-behavior-x: contain;
	-webkit-overflow-scrolling: touch;
}
[role='tablist']::-webkit-scrollbar {
	display: none;
}
[role='tab'] {
	scroll-snap-align: start;
	position: relative;
	flex: none;
	min-height: var(--office-ribbon-tab-height);
	padding: var(--office-space-1-5) var(--office-space-3);
	border: 0;
	border-radius: 0;
	background: transparent;
	color: var(--office-muted-foreground);
	font: inherit;
	font-size: var(--office-font-size);
	cursor: pointer;
}
[role='tab']:hover {
	color: var(--office-foreground);
	background: var(--office-surface);
}
/*
 * When the tabs do not fit (a phone, or a host's add-in tabs) the strip scrolls: the edge with more
 * tabs fades out and the chevron in the end slot pages through them (ribbon-tab-cue.ts sets the
 * attributes). A tab under the fade stays focusable; the arrow keys scroll it into view. The fade is
 * as wide as the chevron (a target); a mask reads only alpha, so its opaque stop is plain black.
 */
:host([data-tabs-end]) [role='tablist'] {
	mask-image: linear-gradient(to right, black calc(100% - var(--office-target-size)), transparent);
}
:host([data-tabs-start]) [role='tablist'] {
	mask-image: linear-gradient(to left, black calc(100% - var(--office-target-size)), transparent);
}
:host([data-tabs-start][data-tabs-end]) [role='tablist'] {
	mask-image: linear-gradient(
		to right,
		transparent,
		black var(--office-target-size),
		black calc(100% - var(--office-target-size)),
		transparent
	);
}
[role='tab'][aria-selected='true'] {
	color: var(--office-accent-ink);
}
[role='tab'][aria-selected='true']::after {
	content: '';
	position: absolute;
	inset: auto 0 0;
	height: var(--office-tab-indicator-width);
	background: var(--office-accent);
}
[role='tab'][data-contextual],
[role='tab'][data-contextual][aria-selected='true'] {
	color: var(--office-ribbon-contextual);
}
[role='tab'][data-contextual][aria-selected='true']::after {
	background: var(--office-ribbon-contextual);
}
[role='tab']:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
/* The File tab is filled with the accent, and \`--office-ring\` is a shade of the accent: the ring
   was drawn in the colour it sat on, so focus showed nothing at all. */
.file:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring-on-accent);
	outline-offset: calc(-1 * var(--office-focus-width));
}
slot[name='end'] {
	display: flex;
	flex: none;
}
::slotted(.tab-scroll-more) {
	flex: none;
	align-self: center;
	inline-size: var(--office-target-size);
	block-size: var(--office-target-size);
	margin-inline: var(--office-space-1);
	padding: 0;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size-lg);
	cursor: pointer;
}
::slotted(.tab-scroll-more[hidden]) {
	display: none;
}
::slotted(.tab-scroll-more:focus-visible) {
	outline: var(--office-focus-width) solid var(--office-ring);
}
::slotted([slot='search']) {
	align-self: center;
}
/* The auto start margin keeps the actions, and the collapse button after them, at the right end of
   the tab row even while the slot is empty. */
slot[name='actions'] {
	display: flex;
	flex: none;
	align-items: center;
	gap: var(--office-space-1);
	margin-inline: auto var(--office-space-1);
}

.collapse {
	flex: none;
	align-self: center;
	width: var(--office-target-size);
	height: var(--office-target-size);
	margin-inline: 0 var(--office-space-1);
	padding: 0;
	border: 0;
	border-radius: var(--office-radius-sm);
	background: none;
	color: var(--office-muted-foreground);
	cursor: pointer;
}
.collapse[hidden] {
	display: none;
}
.collapse:hover {
	background: var(--office-surface);
}
.collapse:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
}
.collapse .glyph {
	width: var(--office-icon-size);
	height: var(--office-icon-size);
	fill: none;
	stroke: currentColor;
	stroke-width: 1.5;
	transform: rotate(90deg);
}
.collapse[aria-pressed='true'] .glyph {
	transform: rotate(-90deg);
}
:host([collapsed][peek]) {
	position: relative;
}
:host([collapsed][peek]) ::slotted([data-ribbon-tab]:not([hidden])) {
	position: absolute;
	inset: 100% 0 auto;
	z-index: 60;
	border-bottom: var(--office-border-width) solid var(--office-border);
	background: var(--office-background);
	border-radius: 0 0 var(--_office-look-toolbar-radius, 0) var(--_office-look-toolbar-radius, 0);
	box-shadow: var(--office-shadow);
}

@media (max-width: 760px), (pointer: coarse) {
	.file,
	[role='tab'] {
		min-height: var(--office-target-size-touch);
	}
	[role='tab'] {
		min-width: var(--office-target-size-touch);
	}
}
@media (pointer: coarse) {
	.collapse {
		width: var(--office-target-size-touch);
		height: var(--office-target-size-touch);
	}
}
@media (max-width: 760px), (pointer: coarse) {
	.file {
		min-width: var(--office-ribbon-file-min-width);
	}
}
/* A phone portrait row cannot hold the tabs and the actions: the tabs keep the first row (File, a
   scrolling tab strip and its chevron) and the actions wrap under them. The strip has no basis, so
   the chevron never wraps onto a row of its own; the zero-height break ends the first row. */
@media (max-width: 520px) {
	.head {
		flex-wrap: wrap;
	}
	.head::after {
		content: '';
		order: 1;
		flex-basis: 100%;
	}
	[role='tablist'] {
		flex: 1 1 0;
	}
	slot[name='actions'] {
		order: 2;
	}
	.collapse {
		order: 3;
	}
}
@media (forced-colors: active) {
	.file {
		border: var(--office-border-width) solid ButtonText;
	}
	[role='tab'][aria-selected='true'],
	[role='tab'][data-contextual][aria-selected='true'] {
		color: CanvasText;
	}
	[role='tab'][aria-selected='true']::after,
	[role='tab'][data-contextual][aria-selected='true']::after {
		background: Highlight;
	}
}

/* See theme.ts. */
@media (forced-colors: active) {
	.file,
	.file:hover {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
	.file:focus-visible {
		outline-color: HighlightText;
	}
}
`,Pt=class extends T{static styles=S(_t);static properties={selected:{type:String,noAccessor:!0},label:{type:String},fileLabel:{attribute:"file-label",type:String},noFile:{attribute:"no-file",...y},fileExpanded:{attribute:"file-expanded",type:String},fileKeytip:{attribute:"file-keytip",type:String},collapsible:y,collapsed:y,peek:y,collapseLabel:{attribute:"collapse-label",type:String},items:{attribute:!1},tabs:{state:!0}};tabCue=new Bt(this);chosen=null;constructor(){super(),this.label=null,this.fileLabel=null,this.noFile=!1,this.fileExpanded=null,this.fileKeytip=null,this.collapsible=!1,this.collapsed=!1,this.peek=!1,this.collapseLabel=null,this.items=null,this.tabs=[]}get selected(){if(this.items)return this.items.some(t=>t.id===this.chosen)?this.chosen??"":"";let e=this.shown();return e.find(t=>t.dataset.ribbonTab===this.chosen)?.dataset.ribbonTab??e[0]?.dataset.ribbonTab??""}set selected(e){this.chosen=e,this.reflectAttribute("selected",e,{}),this.requestUpdate("selected")}focusFile(){let e=this.fileButton();e?e.focus():this.focusTab()}focusTab(){this.renderRoot.querySelector('[role="tab"][aria-selected="true"]')?.focus()}tabButton(e){return this.renderRoot.querySelector(`[role="tab"][data-tab="${CSS.escape(e)}"]`)}fileButton(){return this.noFile?null:this.renderRoot.querySelector(".file")}setTabHidden(e,t,i){let o=this.panels().find(r=>r.dataset.ribbonTab===e);if(!o)return;let a=new Set((o.dataset.tabHiddenBy??"").split(" ").filter(Boolean));i?a.add(t):a.delete(t),a.size?o.dataset.tabHiddenBy=[...a].join(" "):delete o.dataset.tabHiddenBy,o.toggleAttribute("data-tab-hidden",a.size>0)}panels(){return[...this.children].filter(e=>e instanceof HTMLElement&&!!e.dataset.ribbonTab)}shown(){return this.panels().filter(e=>e.dataset.tabHidden===void 0)}build(){this.tabs=this.items?Ht(this.items):Rt(this.shown())}userCollapsed;shortQuery;applyAuto=()=>{if(!this.collapsible)return;let e=Mt(this.shortQuery?.matches??!1,this.userCollapsed);e!==this.collapsed&&(this.collapsed=e,this.peek=!1)};setCollapsed(e){this.userCollapsed=e,e!==this.collapsed&&(this.collapsed=e,this.peek=!1,this.fire("office-ribbon-collapse",{collapsed:e}))}onOutside=e=>{e.composedPath().includes(this)||(this.peek=!1)};onTabDoubleClick(e){this.collapsible&&e.target.closest?.('[role="tab"]')&&this.setCollapsed(!this.collapsed)}onPanelClick(e){if(!this.collapsed||!this.peek)return;let t=e.target.closest?.("button");t&&!t.hasAttribute("aria-haspopup")&&!t.closest('[role="tablist"]')&&(this.peek=!1)}willUpdate(e){if(e.has("items")&&this.build(),e.has("collapsible")&&this.applyAuto(),e.has("peek")){let t=this.ownerDocument;this.peek?t.addEventListener("pointerdown",this.onOutside,!0):t.removeEventListener("pointerdown",this.onOutside,!0)}}choose(e){this.collapsible&&this.collapsed&&(this.peek=!0),!(e===this.selected&&!this.items)&&this.fire("office-ribbon-select",{tab:e},!0)&&(this.selected=e)}onTabClick(e){let t=e.target.closest?.('[role="tab"]');t&&this.choose(t.dataset.tab)}onHostKey=e=>{this.collapsible&&e.key==="F1"&&e.ctrlKey?(e.preventDefault(),this.setCollapsed(!this.collapsed)):e.key==="Escape"&&this.peek&&(this.peek=!1)};onKey(e){let t=[...this.renderRoot.querySelectorAll('[role="tab"]')],i=e.target.closest?.('[role="tab"]'),o=i?t.indexOf(i):t.findIndex(n=>n.dataset.tab===this.selected),a=Dt(t,o,e.key);if(!a)return;e.preventDefault();let r=a.dataset.tab;this.items?.some(n=>n.id===r&&n.activateOnFocus===!1)||this.choose(r),this.items?a.focus():this.focusTab()}watcher;connectedCallback(){this.build(),super.connectedCallback(),this.addEventListener("keydown",this.onHostKey),this.shortQuery=this.ownerDocument.defaultView?.matchMedia?.(Ut),this.shortQuery?.addEventListener("change",this.applyAuto),this.tabCue.ensure(),this.applyAuto();let e=this.ownerDocument.defaultView?.MutationObserver;this.watcher=e?new e(()=>this.build()):void 0,this.watcher?.observe(this,{attributes:!0,subtree:!0,attributeFilter:["data-tab-hidden","data-label"]})}disconnectedCallback(){super.disconnectedCallback(),this.removeEventListener("keydown",this.onHostKey),this.watcher?.disconnect(),this.tabCue.stop(),this.shortQuery?.removeEventListener("change",this.applyAuto),this.ownerDocument.removeEventListener("pointerdown",this.onOutside,!0),this.watcher=void 0}revealed;updated(){let e=this.selected;this.isConnected&&this.tabCue.ensure();let t=this.collapsed&&!this.peek;if(!this.items)for(let i of this.panels())i.hidden=t||i.dataset.ribbonTab!==e;this.revealed?.selected===e&&this.revealed.tabs===this.tabs||(this.revealed={selected:e,tabs:this.tabs},Vt(this.tabButton(e)))}render(){let e=this.selected;return d`
			<div class="head" part="head">
				<slot name="quick-access"></slot>
				<button
					class="file"
					part="file"
					type="button"
					aria-haspopup="dialog"
					aria-expanded=${String(this.fileExpanded==="true")}
					data-keytip=${v(this.noFile?void 0:this.fileKeytip??void 0)}
					?hidden=${b(this.noFile)}
					@click=${()=>this.fire("office-ribbon-file",{})}
					>${this.fileLabel??"File"}</button
				>
				<div
					role="tablist"
					part="tabs"
					aria-label=${this.label??"Ribbon"}
					@click=${this.onTabClick}
					@keydown=${this.onKey}
					@dblclick=${this.onTabDoubleClick}
				>
					${this.tabs.map(t=>d`<button
								type="button"
								role="tab"
								id="tab-${t.id}"
								data-tab=${t.id}
								data-contextual=${v(t.contextual?"":void 0)}
								data-keytip=${v(t.keytip)}
								data-keytip-panel=${v(t.keytipPanel)}
								title=${v(t.title)}
								aria-selected=${String(t.id===e)}
								tabindex=${t.id===e?0:-1}
								>${t.label}</button
							>`)}
				</div>
				<slot name="search"></slot>
				<slot name="end"></slot>
				<slot name="actions" part="actions"></slot>
				<button
					class="collapse"
					part="collapse"
					type="button"
					aria-pressed=${String(this.collapsed)}
					aria-label=${this.collapseLabel??"Collapse the ribbon"}
					title=${this.collapseLabel??"Collapse the ribbon"}
					?hidden=${!this.collapsible}
					@click=${()=>this.setCollapsed(!this.collapsed)}
				>
					${x("chevronLeft","glyph")}
				</button>
			</div>
			<slot @slotchange=${this.build} @click=${this.onPanelClick}></slot>
		`}},Li=$("office-ui-ribbon",()=>Pt),jt=`:host {
	display: inline-flex;
	flex: none;
	align-items: center;
	gap: var(--office-space-1-5);
	padding-inline-start: var(--office-space-2);
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size);
}
[hidden] {
	display: none !important;
}
.glyph {
	flex: none;
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
.glyph:not([data-painted]) {
	display: none;
}
.mode {
	position: relative;
	display: inline-flex;
	align-items: center;
	height: var(--office-control-height-md);
}
.mode > .glyph {
	position: absolute;
	inset-inline-start: var(--office-space-2);
	pointer-events: none;
}
.mode-select {
	height: var(--office-control-height-md);
	padding: 0 var(--office-space-1-5) 0 calc(var(--office-space-2) * 2 + var(--office-icon-size-md));
	border: var(--office-border-width) solid var(--office-field-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-background);
	color: var(--office-foreground);
	font: inherit;
	cursor: pointer;
}
button {
	position: relative;
	display: inline-flex;
	align-items: center;
	gap: var(--office-space-1-5);
	height: var(--office-control-height-md);
	padding: 0 var(--office-space-2-5);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: transparent;
	color: var(--office-foreground);
	font: inherit;
	white-space: nowrap;
	cursor: pointer;
}
.comments:hover {
	background: var(--office-surface);
}
.comments[aria-pressed='true'] {
	background: var(--office-selected);
}
.badge {
	min-width: var(--office-space-4);
	padding: 0 var(--office-space-1);
	border-radius: var(--office-radius-full);
	background: var(--office-accent);
	color: var(--office-accent-foreground);
	font-size: var(--office-font-size-2xs);
	line-height: var(--office-space-4);
	text-align: center;
}
.share {
	padding: 0 var(--office-space-3);
	border-color: var(--office-accent);
	background: var(--office-accent);
	color: var(--office-accent-foreground);
}
.share:hover,
.share[aria-pressed='true'] {
	/* Darkened here rather than read from --office-accent-hover, which resolves where the theme
	   is installed and so would miss a product's own accent. */
	filter: brightness(0.88);
}
.mode-select:focus-visible,
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
/* Narrow windows keep the icons and drop the labels, as Office's simplified layout does. */
@media (max-width: 900px) {
	.label {
		display: none;
	}
	button {
		padding: 0 var(--office-space-1-5);
	}
}

/* Forced colours: selected, current and pressed states keep a system highlight. */
@media (forced-colors: active) {
	.comments[aria-pressed='true'] {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}

/* See theme.ts. */
@media (forced-colors: active) {
	.badge,
	.share {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,Nt=class extends T{static modeEvent="office-ribbon-mode";static commentsEvent="office-ribbon-comments";static shareEvent="office-ribbon-share";static styles=S(jt);static properties={modes:{attribute:!1},mode:{type:String},modeLabel:{attribute:"mode-label",type:String},commentsLabel:{attribute:"comments-label",type:String},commentsTitle:{attribute:"comments-title",type:String},commentsPressed:{attribute:"comments-pressed",...y},commentsCount:{attribute:"comments-count",type:Number},noComments:{attribute:"no-comments",...y},shareLabel:{attribute:"share-label",type:String},shareTitle:{attribute:"share-title",type:String},sharePressed:{attribute:"share-pressed",...y},noShare:{attribute:"no-share",...y}};constructor(){super(),this.modes=[],this.mode="",this.modeLabel="Editing mode",this.commentsLabel="Comments",this.commentsTitle=null,this.commentsPressed=!1,this.commentsCount=0,this.noComments=!1,this.shareLabel="Share",this.shareTitle=null,this.sharePressed=!1,this.noShare=!1}control(e){return this.renderRoot.querySelector(`[part="${e}"]`)}onMode(e){e.stopPropagation();let t=e.target,i=t.value;t.value=this.mode,i!==this.mode&&this.fire(this.events().modeEvent,{mode:i})}events(){return this.constructor}updated(){let e=this.control("mode-select");e&&e.value!==this.mode&&(e.value=this.mode)}render(){let e=this.modes??[],t=Number(this.commentsCount)||0,i=this.commentsTitle??this.commentsLabel,o=this.shareTitle??this.shareLabel;return d`<label class="mode" part="mode" ?hidden=${e.length===0}>${x("pencil","glyph")}<select class="mode-select" part="mode-select" aria-label=${this.modeLabel} title=${this.modeLabel} @change=${this.onMode}>${e.map(a=>d`<option value=${a.value} ?selected=${a.value===this.mode}>${a.label}</option>`)}</select></label><button class="comments" part="comments" type="button" aria-label=${this.commentsLabel} title=${t>0?`${i} (${t})`:i} aria-pressed=${String(b(this.commentsPressed))} ?hidden=${b(this.noComments)} @click=${()=>this.fire(this.events().commentsEvent,{})}>${x("message","glyph")}<span class="label">${this.commentsLabel}</span>${t>0?d`<span class="badge" aria-hidden="true">${t}</span>`:""}</button><button class="share" part="share" type="button" aria-label=${this.shareLabel} title=${o} aria-pressed=${String(b(this.sharePressed))} ?hidden=${b(this.noShare)} @click=${()=>this.fire(this.events().shareEvent,{})}>${x("share","glyph")}<span class="label">${this.shareLabel}</span></button>`}},Fi=$("office-ui-ribbon-actions",()=>Nt),Kt=`/* Fill the ribbon row as a group does, so a group's caption keeps its place inside a section. */
:host {
	display: inline-flex;
	align-self: stretch;
	align-items: stretch;
}
::slotted(*) {
	flex: none;
}
`,It={display:"flex",flexDirection:"column",gap:ve("--office-space-0")};function Ve(e,t,i){i===void 0?e.removeAttribute(t):e.setAttribute(t,String(i))}function Wt(e,t,i){e.setAttribute(i,t.id),e.setAttribute("label",t.label),e.setAttribute("title",t.title??t.label),e.setAttribute("icon",t.icon),t.badge?e.setAttribute("badge",String(t.badge)):e.removeAttribute("badge"),t.size&&e.setAttribute("size",t.size);for(let o of["disabled","active","compact","hidden","caret"])e.toggleAttribute(o,t[o]===!0);Ve(e,"pressed",t.pressed),Ve(e,"expanded",t.expanded)}var Gt=class extends T{static styles=S(Kt);static groupTag="office-ui-ribbon-group";static commandTag="office-ui-button";static groupIdAttribute="data-ribbon-group";static commandIdAttribute="command";#i=[];#e=new Map;#t=new Map;render(){return d`<slot></slot>`}get groups(){return this.#i}set groups(e){this.#i=e??[],this.#o()}connectedCallback(){super.connectedCallback(),this.#o()}#o(){let e=this.constructor,t=this.ownerDocument,i=this.#i,o=new Set(i.map(r=>r.id)),a=new Set(i.flatMap(r=>r.commands.map(n=>n.id)));for(let[r,n]of this.#t)a.has(r)||(n.remove(),this.#t.delete(r));for(let[r,n]of this.#e)o.has(r)||(n.el.remove(),this.#e.delete(r));for(let[r,n]of i.entries()){let s=this.#e.get(n.id);s||(s={el:t.createElement(e.groupTag),columns:new Map},this.#e.set(n.id,s)),s.el.setAttribute(e.groupIdAttribute,n.id),s.el.setAttribute("label",n.label),this.children[r]!==s.el&&this.insertBefore(s.el,this.children[r]??null);let c=new Map;for(let f of n.commands){let l=s.el;if(f.column!==void 0){let p=s.columns.get(f.column);p||(p=t.createElement("div"),Object.assign(p.style,It),s.columns.set(f.column,p),s.el.append(p)),l=p}let u=this.#t.get(f.id);u||(u=t.createElement(e.commandTag),this.#t.set(f.id,u)),Wt(u,f,e.commandIdAttribute);let h=c.get(l)??0;l.children[h]!==u&&l.insertBefore(u,l.children[h]??null),c.set(l,h+1)}}}},qi=$("office-ui-ribbon-section",()=>Gt,[qe,Fe]);function Qt(e,t,i){let o=String(e.draft[t.key]??"").split(",").filter(Boolean),a=new Map(t.choices.map(u=>[u.value,u.label])),r=o.filter(u=>a.has(u)),n=t.choices.filter(u=>!o.includes(u.value)),s=u=>e.set(t.key,u.join(",")),c=u=>{if(!(u.currentTarget instanceof HTMLButtonElement))return;let h=u.currentTarget.parentElement?.querySelector("select");!h?.value||!a.has(h.value)||o.includes(h.value)||(s([...o,h.value]),h.disabled?h.closest(".ordered-list")?.querySelector("li:last-child button")?.focus():h.focus())},f=(u,h,p)=>{if(!p||!(u.currentTarget instanceof HTMLButtonElement))return;let k=u.currentTarget;s(o.map(m=>m===h?p:m===p?h:m)),k.focus()},l=(u,h)=>{if(!(u.currentTarget instanceof HTMLButtonElement))return;let p=u.currentTarget.closest(".ordered-list");s(o.filter(k=>k!==h)),p?.querySelector("select")?.focus()};return d`<div class="ordered-list" data-key=${t.key}>
		${r.length?d`<ol role="list" aria-label=${t.label}>
						${z(r,u=>u,(u,h)=>{let p=a.get(u)??u,k=m=>pe(m,{command:p});return d`<li>
									<span>${p}</span>
									<button
										type="button"
										aria-label=${k(t.moveUpLabel)}
										title=${k(t.moveUpLabel)}
										?disabled=${i}
										aria-disabled=${h===0?"true":"false"}
										@click=${m=>f(m,u,r[h-1])}
										>↑</button
									>
									<button
										type="button"
										aria-label=${k(t.moveDownLabel)}
										title=${k(t.moveDownLabel)}
										?disabled=${i}
										aria-disabled=${h===r.length-1?"true":"false"}
										@click=${m=>f(m,u,r[h+1])}
										>↓</button
									>
									<button
										type="button"
										aria-label=${k(t.removeLabel)}
										title=${k(t.removeLabel)}
										?disabled=${i}
										@click=${m=>l(m,u)}
										>×</button
									>
								</li>`})}
					</ol>`:d`<p class="desc">${t.emptyLabel}</p>`}
		<div class="row ordered-list-add">
			<label class="label" for=${`choices-${t.key}`}>${t.availableLabel}</label>
			<select id=${`choices-${t.key}`} ?disabled=${i||!n.length}>
				${z(n,u=>u.value,u=>d`<option value=${u.value}>${u.label}</option>`)}
			</select>
			<button type="button" ?disabled=${i||!n.length} @click=${c}
				>${t.addLabel}</button
			>
		</div>
	</div>`}function Zt(e,t,i){let o=Number(e);return Number.isFinite(o)&&e.trim()!==""?Math.min(i,Math.max(t,o)):void 0}function Yt(e,t){let{draft:i}=e,o=i[t.key],a=!!(t.disabled||t.enabledBy&&i[t.enabledBy]!==!0);if(t.kind==="ordered-list")return Qt(e,t,a);let r=t.info?d`<span class="info" title=${t.info} role="img" aria-label=${t.info}>i</span>`:"",n=d`<span class="label">${t.label}${r}</span>`,s;if(t.kind==="toggle")s=d`${n}<input
				type="checkbox"
				.checked=${o===!0}
				?disabled=${a}
				@change=${c=>e.set(t.key,c.target.checked)}
			/>`;else if(t.kind==="select"){let c=String(o??t.choices[0]?.value??"");s=d`${n}<select
				aria-label=${t.label}
				?disabled=${a}
				@change=${f=>e.set(t.key,f.target.value)}
			>
				${t.choices.map(f=>d`<option value=${f.value} .selected=${f.value===c}
							>${f.label}</option
						>`)}
			</select>`}else t.kind==="number"?s=d`${n}<span class="number"
				><input
					type="number"
					min=${t.min}
					max=${t.max}
					step=${v(t.step?String(t.step):void 0)}
					aria-label=${t.label}
					.value=${o===void 0?"":String(o)}
					?disabled=${a}
					@change=${c=>{let f=c.target,l=Zt(f.value,t.min,t.max);l===void 0?f.value=String(i[t.key]??""):(f.value=String(l),e.set(t.key,l))}}
				/>${t.unit?d`<span class="unit">${t.unit}</span>`:""}</span
			>`:s=d`${n}<input
				type="text"
				maxlength=${v(t.maxLength?String(t.maxLength):void 0)}
				aria-label=${t.label}
				.value=${o===void 0?"":String(o)}
				?disabled=${a}
				@input=${c=>e.set(t.key,c.target.value)}
			/>`;return d`<label
		class="row${t.indent?" indent":""}"
		data-key=${t.key}
		?data-disabled=${a}
		title=${v(t.disabled)}
		>${s}</label
	>`}var Xt=`:host {
	display: contents;
}
office-ui-dialog {
	--office-dialog-width: var(--office-options-width);
	--office-dialog-max-width: var(--office-options-width);
	--office-dialog-max-height: 88vh;
}
.custom {
	max-height: calc(88vh - var(--office-options-chrome-height));
	overflow: auto;
	font-size: var(--office-font-size-sm);
}
.layout {
	display: grid;
	grid-template-columns: var(--office-options-nav-width) minmax(0, 1fr);
	height: var(--office-options-height);
	max-height: calc(88vh - var(--office-options-chrome-height));
	margin: calc(-1 * var(--office-space-4));
	font-size: var(--office-font-size-sm);
}
nav {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-0);
	padding: var(--office-space-2);
	border-inline-end: var(--office-border-width) solid var(--office-border);
	overflow: auto;
}
nav button {
	padding: var(--office-space-2) var(--office-space-2-5);
	border: 0;
	border-radius: var(--office-radius);
	background: transparent;
	color: inherit;
	font: inherit;
	text-align: start;
	white-space: nowrap;
	cursor: pointer;
}
nav button:hover {
	background: var(--office-selected);
}
nav button[aria-selected='true'] {
	background: color-mix(in srgb, var(--office-accent) 14%, transparent);
	color: var(--office-accent-ink);
	font-weight: 600;
}
nav button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
[role='tabpanel'] {
	min-width: 0;
	padding: var(--office-space-3-5) var(--office-space-5);
	overflow: auto;
}
.lead {
	margin: 0 0 var(--office-space-3);
	font-weight: 600;
}
.unavailable {
	margin: 0 0 var(--office-space-3);
	color: var(--office-muted-foreground);
}
section {
	margin: 0 0 var(--office-space-4);
}
h3 {
	margin: 0 0 var(--office-space-1);
	padding-bottom: var(--office-space-0);
	border-bottom: var(--office-border-width) solid var(--office-border);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-2xs);
	font-weight: 700;
	letter-spacing: 0.04em;
	text-transform: uppercase;
}
.desc {
	margin: 0 0 var(--office-space-2);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}
.row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--office-space-3);
	min-height: var(--office-options-row-height);
	padding: var(--office-space-0) 0;
	cursor: pointer;
}
.row.indent {
	padding-inline-start: var(--office-space-6);
}
.row[data-disabled] {
	color: var(--office-muted-foreground);
	cursor: default;
}
.label {
	display: inline-flex;
	align-items: center;
	gap: var(--office-space-1);
	min-width: 0;
}
input[type='text'],
input[type='number'],
select {
	box-sizing: border-box;
	max-width: 55%;
	padding: var(--office-space-1) var(--office-space-1-5);
	border: var(--office-border-width) solid var(--office-field-border);
	border-radius: var(--office-field-radius);
	background: var(--office-field-background);
	color: var(--office-field-foreground);
	font: inherit;
}
input[type='text']:focus-visible,
input[type='number']:focus-visible,
select:focus-visible {
	border-color: var(--office-field-border-focus);
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
input[type='text'] {
	width: var(--office-options-text-width);
}
input[type='number'] {
	width: var(--office-options-number-width);
	text-align: end;
}
input:disabled,
select:disabled {
	opacity: 0.55;
}
input[type='checkbox'] {
	flex: none;
	width: var(--office-options-check-size);
	height: var(--office-options-check-size);
	margin: 0;
	appearance: none;
	display: inline-grid;
	place-content: center;
	box-sizing: border-box;
	border: var(--office-border-width) solid var(--office-checkbox-border);
	border-radius: var(--office-checkbox-radius);
	background: var(--office-checkbox-background);
	cursor: inherit;
}
input[type='checkbox']:checked {
	border-color: var(--office-checkbox-accent);
	background: var(--office-checkbox-accent);
}
input[type='checkbox']:checked::after {
	content: '';
	width: calc(var(--office-options-check-size) * 0.7);
	height: calc(var(--office-options-check-size) * 0.7);
	background: var(--office-checkbox-accent-foreground);
	clip-path: polygon(14% 52%, 0 66%, 38% 100%, 100% 22%, 86% 8%, 38% 72%);
}
input[type='checkbox']:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
@media (forced-colors: active) {
	input[type='checkbox']:checked {
		background: Highlight;
	}
	input[type='checkbox']:checked::after {
		background: HighlightText;
	}
}
.number {
	display: inline-flex;
	align-items: center;
	gap: var(--office-space-1-5);
}
.unit {
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}
.info {
	display: inline-grid;
	place-items: center;
	flex: none;
	width: var(--office-info-size);
	height: var(--office-info-size);
	border: var(--office-border-width) solid currentColor;
	border-radius: 50%;
	font-size: var(--office-font-size-3xs);
	font-style: normal;
	color: var(--office-accent-ink);
	opacity: 0.75;
	cursor: help;
}
.actions {
	display: flex;
	flex: 1;
	justify-content: flex-end;
	gap: var(--office-space-2);
}
.actions button,
.ordered-list button,
.section-action {
	min-width: var(--office-dialog-button-min-width);
	min-height: var(--office-control-height-md);
	padding: 0 var(--office-space-3);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-surface);
	color: inherit;
	font: inherit;
	font-size: var(--office-font-size-sm);
	cursor: pointer;
}
.actions button:hover,
.section-action:hover,
.ordered-list button:hover:not(:disabled, [aria-disabled='true']) {
	background: var(--office-selected);
}
.ordered-list ol {
	margin: var(--office-space-2) 0 0;
	padding: 0;
	list-style: none;
}
.ordered-list li {
	display: flex;
	align-items: center;
	gap: var(--office-space-1);
	padding: var(--office-space-0) 0;
}
.ordered-list li span,
.ordered-list-add label {
	flex: 1;
}
.ordered-list-add {
	flex-wrap: wrap;
	cursor: auto;
}
.ordered-list li button {
	min-width: var(--office-control-height-md);
	padding: 0 var(--office-space-1);
}
.ordered-list button:is(:disabled, [aria-disabled='true']) {
	opacity: 0.55;
	cursor: default;
}
.ordered-list button:focus-visible,
.section-action:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
.actions .primary {
	border-color: var(--office-accent);
	background: var(--office-accent);
	color: var(--office-accent-foreground);
}
.actions .primary:hover {
	background: var(--office-accent);
	filter: brightness(1.08);
}
@media (max-width: 767px) {
	.layout {
		grid-template-columns: minmax(0, 1fr);
		grid-template-rows: auto minmax(0, 1fr);
	}
	nav {
		flex-direction: row;
		border-inline-end: 0;
		border-bottom: var(--office-border-width) solid var(--office-border);
	}
	nav button,
	.actions button,
	.ordered-list button,
	.section-action {
		min-height: var(--office-target-size-touch);
	}
	.ordered-list li button {
		min-width: var(--office-target-size-touch);
	}
	.row {
		min-height: var(--office-target-size-touch);
	}
	input[type='text'],
	input[type='number'],
	select {
		min-height: var(--office-target-size-touch);
	}
	.actions {
		flex-wrap: wrap;
	}
}
@media (forced-colors: active) {
	nav button[aria-selected='true'] {
		outline: var(--office-border-width) solid Highlight;
	}
}

/* See theme.ts. */
@media (forced-colors: active) {
	.actions .primary {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,Jt={ok:"OK",cancel:"Cancel",reset:"Reset all options",categories:"Categories",close:"Close"},ei=class extends T{static styles=S(Xt);static properties={open:y,live:y,customBody:{...y,attribute:"custom-body"},heading:{type:String},categories:{attribute:!1},defaults:{attribute:!1},labels:{attribute:!1},active:{state:!0}};committed={};draftValues={};constructor(){super(),this.open=!1,this.live=!1,this.customBody=!1,this.heading=null,this.categories=[],this.defaults=null,this.labels={},this.active=""}get draft(){return this.draftValues}get values(){return{...this.committed}}set values(e){this.committed={...e},(!b(this.open)||b(this.live))&&(this.draftValues={...e}),this.requestUpdate("values")}get category(){return this.active}set category(e){this.categories.some(t=>t.id===e)&&(this.active=e)}show(){this.open=!0}close(){let e=b(this.open);this.open=!1,e&&this.fire("office-options-cancel",{})}commit(){let e=Object.keys(this.draftValues).filter(t=>this.draftValues[t]!==this.committed[t]);this.committed={...this.draftValues},this.fire("office-options-change",{values:{...this.committed},changed:e}),this.open=!1}resetAll(){if(b(this.live)){this.fire("office-options-reset",{});return}this.draftValues={...this.draftValues,...this.defaults},this.requestUpdate()}onPaneKey(e){if(e.key!=="Tab")return;let t=e.composedPath()[0];t instanceof Node&&!this.renderRoot.contains(t)&&e.stopPropagation()}onNavKey(e){let t=[...this.renderRoot.querySelectorAll('nav [role="tab"]')],i=t.findIndex(r=>r.getAttribute("aria-selected")==="true"),o={ArrowDown:1,ArrowRight:1,ArrowUp:-1,ArrowLeft:-1}[e.key],a=e.key==="Home"?t[0]:e.key==="End"?t.at(-1):o?t[(i+o+t.length)%t.length]:void 0;a&&(e.preventDefault(),this.category=a.dataset.category,this.renderRoot.querySelector('nav [aria-selected="true"]')?.focus())}syncColorScheme(){let e=this.ownerDocument.createElement("span");e.style.cssText="display:none;background-color:var(--office-background)",this.renderRoot.append(e);let t=/\d+(\.\d+)?/g,i="";try{i=getComputedStyle(e).backgroundColor}catch{}if(e.remove(),!i)return;let[o=255,a=255,r=255]=(i.match(t)??[]).slice(0,3).map(Number);this.style.colorScheme=.2126*o+.7152*a+.0722*r<128?"dark":"light"}updated(e){e.has("open")&&b(this.open)&&this.syncColorScheme(),e.has("active")&&this.active&&this.fire("office-options-category",{id:this.active})}willUpdate(e){this.categories.some(t=>t.id===this.active)||(this.active=this.categories[0]?.id??""),e.has("open")&&b(this.open)&&(this.draftValues={...this.committed})}set(e,t){this.draftValues[e]=t,b(this.live)&&(this.committed[e]=t),this.fire("office-option-input",{key:e,value:t}),this.requestUpdate()}pane(e){return e?d`
			${e.description?d`<p class="lead">${e.description}</p>`:""}
			${e.disabled?d`<p class="unavailable">${e.disabled}</p>`:""}
			${e.sections.map(t=>d`<section>
						<h3>${t.title}</h3>
						${t.description?d`<p class="desc">${t.description}</p>`:""}
						${t.controls.map(i=>Yt(this,i))}
						${t.action?d`<button
										type="button"
										class="section-action"
										aria-haspopup="dialog"
										@click=${()=>t.action?.run()}
										>${t.action.label}</button
									>`:""}
						${t.slot?d`<slot name=${t.slot}></slot>`:""}
					</section>`)}
			${e.custom?d`<slot name="pane-${e.id}"></slot>`:""}
		`:""}render(){let e=this.categories.find(i=>i.id===this.active),t={...Jt,...this.labels};return d`
			<office-ui-dialog
				heading=${this.heading??"Options"}
				close-label=${t.close}
				?open=${b(this.open)}
				@office-dialog-close=${i=>{i.defaultPrevented||(b(this.live)?this.commit():this.close())}}
			>
				${b(this.customBody)?d`<div class="custom" @keydown=${this.onPaneKey}><slot name="body"></slot></div>`:this.layout(e,t)}
			</office-ui-dialog>
		`}layout(e,t){return d`
			<div class="layout">
				<nav
					role="tablist"
					aria-orientation="vertical"
					aria-label=${t.categories}
					@keydown=${this.onNavKey}
				>
					${this.categories.map(i=>d`<button
								type="button"
								role="tab"
								id="tab-${i.id}"
								data-category=${i.id}
								aria-controls="pane"
								aria-selected=${String(i.id===this.active)}
								tabindex=${i.id===this.active?0:-1}
								@click=${()=>this.category=i.id}
								>${i.label}</button
							>`)}
				</nav>
				<div
					role="tabpanel"
					id="pane"
					@keydown=${this.onPaneKey}
					aria-labelledby=${v(e?`tab-${e.id}`:void 0)}
					>${this.pane(e)}</div
				>
			</div>
			<div slot="footer" class="actions">
				${this.defaults?d`<button type="button" class="reset" data-action="reset" @click=${this.resetAll}>
								${t.reset}
							</button>`:""}
				<button type="button" data-action="cancel" @click=${this.close}>${t.cancel}</button>
				<button type="button" class="primary" data-action="ok" @click=${this.commit}>
					${t.ok}
				</button>
			</div>
		`}},Oi=$("office-ui-options-dialog",()=>ei,[G]);function ti(e,t){if(e.match)return e.match(t);let i=t.trim().toLowerCase();return(e.commands??[]).filter(o=>o.label.toLowerCase().includes(i))}var ii=`:host {
	display: block;
	flex: none;
}
:host([data-empty]) {
	display: none !important;
}
[hidden] {
	display: none !important;
}
.bar {
	box-sizing: border-box;
	display: flex;
	align-items: center;
	gap: var(--office-space-1);
	width: 100%;
	height: var(--office-title-bar-height);
	padding: 0 var(--office-space-2);
	border-bottom: var(--office-border-width) solid
		var(--_office-look-clear, var(--office-title-bar-border));
	background: var(--_office-look-clear, var(--office-title-bar-background));
	color: var(--office-title-bar-foreground);
	font: var(--office-font-size-xs)/var(--office-line-height-tight) var(--office-font);
	-webkit-user-select: none;
	user-select: none;
}
:host([placement='belowRibbon']) .bar {
	height: auto;
	min-height: var(--office-title-bar-below-height);
	padding-block: var(--office-space-0);
}
.mark {
	flex: none;
	display: flex;
	align-items: center;
	justify-content: center;
	width: var(--office-title-bar-mark-size);
	height: var(--office-title-bar-mark-size);
	border-radius: var(--office-radius-sm);
	background: var(--office-title-bar-mark-background);
	color: var(--office-title-bar-mark-foreground);
	font-size: var(--office-font-size-2xs);
	font-weight: var(--office-font-weight-bold);
}
.autosave {
	flex: none;
	display: flex;
	align-items: center;
	gap: var(--office-space-1-5);
	padding: 0 var(--office-space-0) 0 var(--office-space-1-5);
	white-space: nowrap;
}
.label,
.dot,
.status {
	color: var(--office-muted-foreground);
	white-space: nowrap;
}
.sep {
	flex: none;
	width: var(--office-border-width);
	height: var(--office-space-4);
	margin: 0 var(--office-space-1);
	background: var(--office-title-bar-border);
}
.qat {
	display: flex;
	align-items: center;
	gap: var(--office-space-0);
	min-width: 0;
}
.qat button,
.search-toggle,
.results button {
	box-sizing: border-box;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: var(--office-space-1);
	min-width: var(--office-control-height-md);
	min-height: var(--office-control-height-md);
	padding: var(--office-space-1);
	border: 0;
	border-radius: var(--office-radius-sm);
	background: transparent;
	color: var(--office-muted-foreground);
	font: inherit;
	cursor: pointer;
	touch-action: manipulation;
}
.qat button:hover:not(:disabled),
.search-toggle:hover:not(:disabled) {
	background: var(--office-selected);
}
.qat button:active:not(:disabled),
.search-toggle:active:not(:disabled) {
	opacity: 0.7;
}
.qat button:disabled {
	opacity: 0.4;
	cursor: not-allowed;
}
.qat small {
	font-size: var(--office-font-size-xs);
	white-space: nowrap;
}
svg {
	flex: none;
	width: var(--office-icon-size);
	height: var(--office-icon-size);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
.file {
	display: flex;
	align-items: baseline;
	gap: var(--office-space-1-5);
	min-width: 0;
	padding: 0 var(--office-space-1);
	flex: 0 1 auto;
}
/* \`centered\`: the file name sits in the middle of the bar, as in Visio's window title. */
@media (min-width: 761px) {
	:host([centered]) .bar {
		position: relative;
	}
	:host([centered]) .file {
		position: absolute;
		inset-inline-start: 50%;
		transform: translateX(-50%);
	}
	:host([centered][dir='rtl']) .file {
		transform: translateX(50%);
	}
}
.name {
	max-width: var(--office-title-bar-name-max-width);
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	color: var(--office-title-bar-name-foreground);
	font-size: var(--office-font-size-sm);
	font-weight: var(--office-font-weight-medium);
}
.status.saving {
	color: var(--office-warning);
}
.status.error {
	color: var(--office-danger);
}
.search {
	position: relative;
	flex: 1;
	display: flex;
	justify-content: center;
	min-width: 0;
	padding: 0 var(--office-space-2);
}
.box {
	position: relative;
	width: 100%;
	max-width: var(--office-title-bar-search-max-width);
	min-width: 0;
}
.box > [part='search'] {
	width: 100%;
}
.results {
	position: absolute;
	z-index: var(--office-z-popover);
	top: calc(100% + var(--office-space-1));
	right: 0;
	left: 0;
	max-height: var(--office-title-bar-results-max-height);
	overflow-y: auto;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--_office-look-menu-radius, var(--office-radius-lg));
	background: var(--office-popover);
	color: var(--office-popover-foreground);
	box-shadow: var(--_office-look-menu-shadow, var(--office-shadow-lg));
}
.heading {
	padding: var(--office-space-1-5) var(--office-space-3);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-2xs);
	font-weight: var(--office-font-weight-bold);
	letter-spacing: 0.05em;
	text-transform: uppercase;
}
.empty {
	padding: var(--office-space-2) var(--office-space-3);
	color: var(--office-muted-foreground);
}
.results button {
	display: flex;
	width: 100%;
	justify-content: flex-start;
	gap: var(--office-space-2);
	padding: var(--office-space-1-5) var(--office-space-3);
	border-radius: 0;
	color: inherit;
	text-align: start;
}
.results button:hover,
.results button[aria-selected='true'] {
	background: var(--office-title-bar-result-selected);
}
.results .cat {
	margin-inline-start: auto;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-2xs);
	text-transform: capitalize;
}
.results .content {
	border-top: var(--office-border-width) solid var(--office-border);
}
.end {
	flex: none;
	/* Without a search box nothing else pushes the account to the far edge. */
	margin-inline-start: auto;
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: var(--office-space-1);
}
.sr {
	position: absolute;
	width: var(--office-space-px);
	height: var(--office-space-px);
	overflow: hidden;
	clip-path: inset(50%);
	white-space: nowrap;
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
@media (max-width: 767px), (max-width: 1023px) and (max-height: 520px) {
	:host(:not([placement='belowRibbon'], [mobile-quick-access])) {
		display: none !important;
	}
	:host([mobile-quick-access]) .bar > :not(.mark, .qat, .file) {
		display: none;
	}
	:host([mobile-quick-access]) .file {
		flex: 1;
	}
	:host([mobile-quick-access][centered]) .file {
		position: static;
		transform: none;
	}
	:host([mobile-quick-access]) .status {
		overflow: hidden;
		text-overflow: ellipsis;
	}
}
/* Keep room for the document at the short viewports used for reflow. */
@media (max-width: 1023px) and (max-height: 280px) {
	:host([mobile-quick-access]:not([placement='belowRibbon'])) {
		display: none !important;
	}
}
@media (max-width: 1100px) {
	.qat small {
		display: none;
	}
	.name {
		max-width: var(--office-title-bar-name-max-width-narrow);
	}
}
@media (pointer: coarse) {
	.qat button,
	.search-toggle,
	.results button {
		min-width: var(--office-target-size-touch);
		min-height: var(--office-target-size-touch);
	}
	.bar {
		height: auto;
		min-height: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	.bar {
		border-bottom-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	.mark {
		border: var(--office-border-width) solid CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	.label,
	.dot,
	.status,
	.name,
	.qat button,
	.search-toggle,
	.results button {
		color: CanvasText;
	}
	.sep {
		background: CanvasText;
	}
	.qat button:hover:not(:disabled),
	.search-toggle:hover:not(:disabled),
	.results button:hover,
	.results button[aria-selected='true'] {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
	.qat button:disabled {
		color: GrayText;
		opacity: 1;
	}
	.results {
		border-color: CanvasText;
		background: Canvas;
	}
	button:focus-visible {
		outline-color: Highlight;
	}
}
`,_e={fileName:""},oi=class extends T{static autosaveEvent="office-autosave-toggle";static commandEvent="office-command";static searchEvent="office-command-search";static switchTag="office-ui-switch";static searchTag="office-ui-search";static styles=S(ii);static properties={placement:{type:String,noAccessor:!0},stop:{state:!0},found:{state:!0},active:{state:!0},resultsOpen:{state:!0},searchExpanded:{state:!0},live:{state:!0}};model=_e;wasCollapsed=!1;constructor(){super(),this.stop="",this.found=[],this.active=0,this.resultsOpen=!1,this.searchExpanded=!1,this.live=""}get state(){return this.model}set state(e){this.model=e??_e,this.requestUpdate("state")}get placement(){return this.getAttribute("placement")==="belowRibbon"?"belowRibbon":"titleBar"}set placement(e){this.getAttribute("placement")!==e&&this.setAttribute("placement",e),this.requestUpdate("placement")}get searchField(){return this.ensureRendered(),this.renderRoot.querySelector('[part="search"]')}activate(e){this.fire(this.constructor.commandEvent,{command:e})}rendered(){}enabledButtons(){return[...this.renderRoot.querySelectorAll(".qat button:not(:disabled)")]}onQatFocus(e){let t=e.target.closest("button");t?.dataset.command&&(this.stop=t.dataset.command)}onQatKey(e){if(e.ctrlKey||e.metaKey||e.altKey)return;let t=this.enabledButtons(),i=t.findIndex(r=>r===e.target.closest("button")),o=t.length-1,a={ArrowRight:(i+1)%t.length,ArrowLeft:(i+o)%t.length,Home:0,End:o}[e.key]??-1;a>=0&&i>=0&&(e.preventDefault(),t[a]?.focus()),(a>=0||e.key===" "||e.key==="Enter")&&e.stopPropagation()}quickAccess(){let e=this.model.quickAccess,t=e?.items??[],i=t.filter(a=>a.disabled!==!0),o=i.find(a=>a.id===this.stop)??i[0];return d`<div
			class="qat"
			role="toolbar"
			part="quick-access"
			aria-label=${e?.label??""}
			?hidden=${t.length===0}
			@focusin=${this.onQatFocus}
			@keydown=${this.onQatKey}
		>
			${z(t,a=>a.id,a=>d`<button
						type="button"
						data-command=${a.id}
						aria-label=${a.label}
						title=${v(a.title)}
						tabindex=${a===o?0:-1}
						?disabled=${a.disabled===!0}
						@click=${()=>this.activate(a.id)}
						>${x(a.icon,"icon")}${e?.showLabels===!0?d`<small>${a.label}</small>`:""}</button
					>`)}
		</div>`}get query(){return this.searchField?.value??""}openResults(){let e=this.model.search,t=this.query;if(!e||!t.trim())return this.closeResults();this.found=[...ti(e,t)].slice(0,8),this.active=Math.min(this.active,Math.max(this.found.length-1,0)),this.resultsOpen=!0,this.live=this.found.length>0?e.heading:e.empty}closeResults(){this.resultsOpen=!1,this.live="",this.found=[]}expandSearch(){this.searchExpanded=!0,this.isUpdatePending&&this.performUpdate(),this.searchField?.focus()}onSearchFocus(){this.model.search?.collapsed&&!this.searchExpanded&&(this.searchExpanded=!0),this.openResults()}commit(e){let t=this.query;this.searchField.value="",this.closeResults(),this.model.search?.collapsed&&(this.searchExpanded=!1),this.fire(this.constructor.searchEvent,e?{query:t,command:e.id}:{query:t})}onSearchKey(e){let{key:t,ctrlKey:i,metaKey:o}=e,a=this.searchField;t==="Enter"&&a.value.trim()?this.commit(this.found[this.active]):t==="Escape"&&a.value?(a.value="",this.closeResults()):t==="Escape"&&this.model.search?.collapsed&&this.searchExpanded?(this.searchExpanded=!1,this.isUpdatePending&&this.performUpdate(),this.renderRoot.querySelector(".search-toggle")?.focus()):(t==="ArrowDown"||t==="ArrowUp")&&this.found.length>0&&(e.preventDefault(),this.active=(this.active+(t==="ArrowDown"?1:this.found.length-1))%this.found.length),!i&&!o&&e.stopPropagation()}onSearchBlur(e){let t=e.relatedTarget,i=this.renderRoot.querySelector(".box");(!t||!i?.contains(t))&&(this.closeResults(),this.model.search?.collapsed&&(this.searchExpanded=!1))}results(e){if(!e||!this.resultsOpen)return d`<div class="results" role="listbox" hidden></div>
				<div class="sr" role="status"></div>`;let t=this.query,i=(o,a)=>{o.preventDefault(),a()};return d`
			<div class="results" role="listbox" ?hidden=${!this.resultsOpen}>
				${this.found.length>0?d`<div class="heading">${e.heading}</div> ${this.found.map((o,a)=>d`<button
											type="button"
											role="option"
											tabindex="-1"
											aria-selected=${String(a===this.active)}
											@mousedown=${r=>i(r,()=>this.commit(o))}
											@mouseenter=${()=>this.active=a}
											><span>${o.label}</span
											><span class="cat">${o.category??""}</span></button
										>`)}`:d`<div class="empty">${e.empty}</div>`}
				${e.content?d`<button
								type="button"
								class="content"
								tabindex="-1"
								@mousedown=${o=>i(o,()=>this.commit())}
								>${x(e.contentIcon??"search","icon")}<span
									>${e.content(t)}</span
								></button
							>`:""}
			</div>
			<div class="sr" role="status">${this.live}</div>
		`}searchBox(){let e=this.model.search,t=!!e?.collapsed&&!this.searchExpanded,i=A(this.constructor.searchTag);return d`<span class="search" ?hidden=${!e}>
			<button
				type="button"
				class="search-toggle"
				part="search-toggle"
				aria-label=${e?.label??""}
				title=${e?.label??""}
				aria-expanded=${String(!t)}
				?hidden=${!e||!t}
				@click=${this.expandSearch}
				>${x(e?.contentIcon??"search","icon")}</button
			>
			<div class="box" ?hidden=${!e||t} @focusout=${this.onSearchBlur}>
				${E`<${i}
					variant="titlebar"
					part="search"
					placeholder=${v(e?.placeholder)}
					aria-label=${v(e?.label)}
					@input=${()=>{this.active=0,this.openResults()}}
					@focusin=${this.onSearchFocus}
					@keydown=${this.onSearchKey}
				></${i}>`}
				${this.results(e)}
			</div>
		</span>`}autosave(){let e=this.model.autosave,t=A(this.constructor.switchTag);return d`<span class="autosave" ?hidden=${!e}>
				<span class="label">${e?.label??""}</span>
				${E`<${t}
					class="switch"
					part="autosave-switch"
					aria-label=${e?.toggleLabel??""}
					title=${e?e.title??e.toggleLabel:""}
					.checked=${e?.enabled===!0}
					?disabled=${e?.available===!1}
					@change=${i=>{this.fire(this.constructor.autosaveEvent,null),i.target.checked=this.model.autosave?.enabled===!0}}
				></${t}>`}
				<span class="label">${e?.stateLabel??""}</span>
			</span>
			<i class="sep" aria-hidden="true" ?hidden=${!e}></i>`}willUpdate(e){let t=this.model.quickAccess?.items??[];this.toggleAttribute("data-empty",this.placement==="belowRibbon"&&t.length===0);let i=!!this.model.search?.collapsed;i!==this.wasCollapsed&&(this.wasCollapsed=i,this.searchExpanded=!1),e.has("state")&&this.resultsOpen&&this.openResults()}updated(){this.rendered()}render(){let e=this.model,t=this.placement==="belowRibbon",i=e.quickAccess?.items??[];return t?d`<div class="bar" part="bar">${this.quickAccess()}</div>`:d`
			<div class="bar" part="bar">
				<span class="mark" aria-hidden="true" ?hidden=${!e.appMark}
					>${e.appMark??""}</span
				>
				${this.autosave()} ${this.quickAccess()}
				<i class="sep" aria-hidden="true" ?hidden=${i.length===0}></i>
				<span class="file">
					<span class="name" part="file-name">${e.fileName}</span>
					<span class="dot" aria-hidden="true" ?hidden=${!e.status}>•</span>
					<span
						class="status${e.tone==="saving"?" saving":""}${e.tone==="error"?" error":""}"
						?hidden=${!e.status}
						>${e.status??""}</span
					>
				</span>
				${this.searchBox()}
				<div class="end">
					<slot name="actions"></slot>
					<slot name="collaboration"></slot>
					<slot name="account"></slot>
				</div>
			</div>
		`}},Ui=$("office-ui-title-bar",()=>oi,[Se,ze]),ai=`/* Tokens: --office-field-*, --office-border, --office-selected. */
:host {
	display: grid;
	gap: var(--office-space-2);
	color: var(--office-foreground);
	font: inherit;
}
.grid {
	display: grid;
	grid-template-columns: repeat(auto-fill, minmax(2.5em, 1fr));
	gap: var(--office-space-0);
	max-height: 15em;
	overflow: auto;
}
.symbol {
	min-width: 2.5em;
	height: 2.5em;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-field-background);
	color: var(--office-field-foreground);
	font-size: var(--office-font-size-lg);
	cursor: pointer;
}
.symbol:hover:not(:disabled),
.symbol:focus-visible {
	background: var(--office-selected);
	border-color: var(--office-field-border-focus);
}
.code {
	display: flex;
	align-items: end;
	gap: var(--office-space-2);
}
label {
	display: grid;
	gap: var(--office-space-1);
	font-size: var(--office-font-size-sm);
}
select,
input {
	width: fit-content;
	max-width: 100%;
	height: var(--office-field-height);
	padding: 0 var(--office-space-2);
	border: var(--office-border-width) solid var(--office-field-border);
	border-radius: var(--office-field-radius);
	background: var(--office-field-background);
	color: var(--office-field-foreground);
	font: inherit;
}
input {
	width: 9ch;
}
select:focus,
input:focus {
	border-color: var(--office-field-border-focus);
	outline: none;
}
.preview {
	min-width: 2.5em;
	height: var(--office-field-height);
	font-size: var(--office-font-size-lg);
	line-height: var(--office-field-height);
	text-align: center;
}
.insert {
	height: var(--office-field-height);
	padding: 0 var(--office-space-3);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-field-background);
	color: var(--office-field-foreground);
	font: inherit;
	cursor: pointer;
}
button:disabled,
select:disabled,
input:disabled {
	opacity: 0.5;
	cursor: default;
}
`,ri=["\xA9","\xAE","\u2122","\xA7","\xB6","\u2020","\u2021","\u2022","\u2026","\u2013","\xB0","\xB1","\xD7","\xF7","\u2260","\u2264","\u2265","\u2248","\u221E","\u221A","\u2211","\u03C0","\u03A9","\xB5","\u20AC","\xA3","\xA5","\xA2","\u2190","\u2192","\u2191","\u2193","\u2194","\u21D2","\u2713","\u2717","\u2605","\u2606","\u25CF","\u25CB","\u25A0","\u25A1","\u25B2","\u25BC","\u25C6","\u2665","\u263A","\xBD"],X=e=>`U+${e.codePointAt(0).toString(16).toUpperCase().padStart(4,"0")}`,si=class extends T{static styles=S(ai);static properties={symbols:{attribute:!1},label:{type:String},fontLabel:{type:String},disabled:y,code:{state:!0},font:{state:!0}};constructor(){super(),this.symbols=ri,this.label=null,this.fontLabel=null,this.disabled=!1,this.code="",this.font=""}pick(e){b(this.disabled)||O(this,"office-symbol-pick",{symbol:e,code:X(e)})}onCode(e){e.stopPropagation(),this.code=e.target.value}insertCode(){let e=W(this.code);e&&this.pick(e)}willUpdate(){this.setAttribute("role","group"),this.setAttribute("aria-label",this.label??"Symbols")}render(){let e=b(this.disabled),t=W(this.code),i=this.font?me(this.font):this.symbols??[];return d`<select
				aria-label=${this.fontLabel??"Font"}
				?disabled=${e}
				@change=${o=>{o.target instanceof HTMLSelectElement&&(this.font=o.target.value)}}
			>
				<option value="">Unicode</option>
				${be.map(o=>d`<option value=${o}>${o}</option>`)} </select
			><div class="grid" part="grid"
				>${i.map(o=>d`<button
							type="button"
							class="symbol"
							title=${`${o} ${X(o)}`}
							aria-label=${`${o} ${X(o)}`}
							?disabled=${e}
							@click=${()=>this.pick(o)}
							>${o}</button
						>`)}</div
			><div class="code" part="code"
				><label
					>Character code<input
						type="text"
						spellcheck="false"
						maxlength="8"
						placeholder="00A9"
						.value=${this.code}
						?disabled=${e}
						@input=${this.onCode}
						@keydown=${o=>{o.key==="Enter"&&(o.preventDefault(),this.insertCode())}} /></label
				><span class="preview" aria-live="polite">${t??""}</span
				><button
					type="button"
					class="insert"
					?disabled=${e||!t}
					@click=${()=>this.insertCode()}
					>Insert</button
				></div
			>`}},ni=$("office-ui-symbol-picker",()=>si);function Mi(e,t){let i=e.ownerDocument,o=i.defaultView?.customElements;G(o),ni(o);let a=i.createElement("office-ui-dialog");a.heading=t.heading,a.closeLabel=t.close;let r=i.createElement("office-ui-symbol-picker");return r.label=t.heading,r.fontLabel=t.font??null,a.append(r),new Promise(n=>{r.addEventListener("office-symbol-pick",s=>{n(s.detail.symbol),a.close()}),a.addEventListener("office-dialog-close",()=>{n(void 0),queueMicrotask(()=>a.remove())}),e.append(a),a.show()})}export{zi as a,Ei as b,Ci as c,Li as d,Fi as e,qi as f,Oi as g,Ui as h,Mi as i};
