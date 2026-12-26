import{g as m,h as a,k as x,l as y,o as w}from"./Y7QWONCA.js";import{b as f,c,f as u}from"./5C7XULRA.js";import{l as p}from"./VLHGUYIN.js";var v=`/* Transparent, over the surface it draws on; only takes the pointer while a Draw tool is on. */
:host {
	position: absolute;
	inset: 0;
	display: none;
	z-index: 3;
	cursor: crosshair;
	touch-action: none;
	user-select: none;
	-webkit-user-select: none;
}
:host([tool='pen']),
:host([tool='pencil']),
:host([tool='highlighter']),
:host([tool='eraser']),
:host([tool='lasso']) {
	display: block;
}
/* Fingers scroll unless Draw with Touch is on; a pen or a mouse always draws. */
:host(:not([touch])) {
	touch-action: pan-x pan-y pinch-zoom;
}
:host([tool='eraser']) {
	cursor: cell;
}
:host([tool='lasso']) {
	cursor: default;
}
svg {
	position: absolute;
	inset: 0;
	width: 100%;
	height: 100%;
	overflow: visible;
	pointer-events: none;
}
.live {
	fill: none;
	stroke-linecap: round;
	stroke-linejoin: round;
}
.lasso {
	fill: none;
	stroke: var(--office-accent);
	stroke-width: 1;
	stroke-dasharray: 4 3;
}
.eraser {
	fill: none;
	stroke: var(--office-foreground);
	stroke-width: 1;
}
/* The ruler stencil shows with or without a tool; with none, only the ruler takes the pointer. */
:host([ruler]) {
	display: block;
}
:host([ruler][tool='']),
:host([ruler]:not([tool])) {
	pointer-events: none;
}
.ruler-layer {
	z-index: 1;
}
.ruler {
	pointer-events: auto;
	cursor: grab;
	touch-action: none;
	outline: none;
}
.ruler-body {
	fill: var(--office-surface);
	fill-opacity: 0.92;
	stroke: var(--office-foreground);
	stroke-width: 1;
}
.ruler:focus-visible .ruler-body {
	stroke: var(--office-accent);
	stroke-width: 2;
}
.ruler-ticks {
	fill: none;
	stroke: var(--office-foreground);
	stroke-width: 1;
}
.ruler-number,
.ruler-angle {
	fill: var(--office-foreground);
	font: 10px var(--office-font);
	text-anchor: middle;
	user-select: none;
}
.ruler-angle {
	font-size: 12px;
}
`,k=48,b=16,$=96/25.4,E=900,M=t=>{let e=((t+180)%360+360)%360-180;return Object.is(e,-0)?0:e},L=class{angle=0;center;length=600;edge(){let t=this.center??{x:0,y:0},e=this.angle*Math.PI/180,i=this.length/2,r=Math.cos(e)*i,s=Math.sin(e)*i;return[{x:t.x-r,y:t.y-s},{x:t.x+r,y:t.y+s}]}#t(t){let[e,i]=this.edge(),r=i.x-e.x,s=i.y-e.y,h=r*r+s*s||1,l=((t.x-e.x)*r+(t.y-e.y)*s)/h,o={x:e.x+l*r,y:e.y+l*s};return{point:o,offset:l,distance:Math.hypot(t.x-o.x,t.y-o.y)}}near(t){let{offset:e,distance:i}=this.#t(t);return e>=0&&e<=1&&i<=b}snap(t){let[e,i]=this.edge(),{offset:r}=this.#t(t),s=Math.max(0,Math.min(1,r));return{...t,x:e.x+(i.x-e.x)*s,y:e.y+(i.y-e.y)*s}}rotate(t){this.angle=M(Math.round((this.angle+t)*10)/10)}moveTo(t){this.center={...t}}place(t){this.center||(this.center={x:t.x+t.width/2,y:t.y+t.height/2},this.length=Math.max(160,Math.min(E,t.width*.8||600)))}key(t){let e={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[t.key];if(!e||t.altKey||t.metaKey)return!1;let[i=0,r=0]=e;if(t.shiftKey)this.rotate((i+r)*(t.ctrlKey?15:1));else{let s=t.ctrlKey?1:10,h=this.center??{x:0,y:0};this.moveTo({x:h.x+i*s,y:h.y+r*s})}return!0}wheel(t){let e=Math.sign(t.deltaY||t.deltaX);e&&this.rotate(e*(t.shiftKey?15:1))}label(t){return`${p("Ruler",t)}, ${p("{angle} degrees",t,{angle:Math.round(this.angle)})}`}render(t,e,i){let r=this.center??{x:0,y:0},s=this.length/2,h="",l=[];for(let o=0,n=-s;n<=s;o++,n=-s+o*$){let d=o%10===0?14:o%5===0?9:5;h+=`M${n.toFixed(2)} 0V${d}`,o%10===0&&o>0&&n<s-8&&l.push(c`<text class="ruler-number" x=${n} y="26">${o/10}</text>`)}return c`<g
			class="ruler"
			part="ruler"
			tabindex="0"
			role="group"
			aria-label=${this.label(e)}
			aria-description=${p("Drag or use the arrow keys to move. Hold Shift and press an arrow key, or turn the mouse wheel, to rotate.",e)}
			transform=${`translate(${r.x*t} ${r.y*t}) rotate(${this.angle}) scale(${t})`}
			@keydown=${i.keydown}
			@wheel=${i.wheel}
		>
			<rect class="ruler-body" x=${-s} y="0" width=${this.length} height=${k} rx="2"></rect>
			<path class="ruler-ticks" d=${h}></path>
			${l}
			<text class="ruler-angle" x="0" y=${k-8}>${Math.round(this.angle)}°</text>
		</g>`}},I=/^#[\da-f]{6}$/iu,g=6,R=4096,D=class extends w{static styles=x(v);static properties={tool:{type:String,reflect:!0},color:{type:String},width:{type:Number},zoom:{type:Number},touch:{...y,reflect:!0},label:{type:String},ruler:{...y,reflect:!0},locale:{type:String}};#t=new L;#r;#l=!1;#i=[];#e;#a=0;#s;#c=t=>this.#M(t);#u=t=>this.#L(t);#p=t=>this.#m(t,!1);#h=t=>this.#m(t,!0);#d=t=>this.#x(t);#f=()=>this.#I();#y=t=>{t.key==="Escape"&&this.#e!==void 0&&this.cancel()};constructor(){super(),this.tool="",this.color="#000000",this.width=2,this.zoom=1,this.touch=!1,this.label="",this.ruler=!1,this.locale=""}get rulerAngle(){return this.#t.angle}connectedCallback(){super.connectedCallback(),this.addEventListener("pointerdown",this.#c),this.addEventListener("pointermove",this.#u),this.addEventListener("pointerup",this.#p),this.addEventListener("pointercancel",this.#h),this.addEventListener("lostpointercapture",this.#h),this.addEventListener("pointerover",this.#d),this.addEventListener("pointerleave",this.#f),this.ownerDocument.addEventListener("keydown",this.#y,!0)}disconnectedCallback(){super.disconnectedCallback(),this.removeEventListener("pointerdown",this.#c),this.removeEventListener("pointermove",this.#u),this.removeEventListener("pointerup",this.#p),this.removeEventListener("pointercancel",this.#h),this.removeEventListener("lostpointercapture",this.#h),this.removeEventListener("pointerover",this.#d),this.removeEventListener("pointerleave",this.#f),this.ownerDocument.removeEventListener("keydown",this.#y,!0),this.#w()}updated(){this.ruler&&!this.#t.center&&this.#k()}#k(){let t=this.getBoundingClientRect(),e=this.parentElement?.getBoundingClientRect(),i=this.ownerDocument.defaultView,r=Math.max(t.left,e?.left??-1/0,0),s=Math.max(t.top,e?.top??-1/0,0),h=Math.min(t.right,e?.right??1/0,i?.innerWidth??1/0),l=Math.min(t.bottom,e?.bottom??1/0,i?.innerHeight??1/0),o=this.#n(),n=h>r&&l>s?{x:(r-t.left)/o,y:(s-t.top)/o,width:(h-r)/o,height:(l-s)/o}:{x:0,y:0,width:600,height:300};this.#t.place(n),this.requestUpdate()}#v(t){return t.composedPath().some(e=>e instanceof Element&&e.classList.contains("ruler"))}#b(t){t.preventDefault(),t.stopPropagation();let e=this.#o(t),i=this.#t.center??e;this.#r={id:t.pointerId,dx:i.x-e.x,dy:i.y-e.y};let r=this.renderRoot.querySelector(".ruler");r?.focus({preventScroll:!0}),r?.setPointerCapture?.(t.pointerId)}#$=t=>{this.#t.key(t)&&(t.preventDefault(),t.stopPropagation(),this.requestUpdate())};#E=t=>{t.preventDefault(),t.stopPropagation(),this.#t.wheel(t),this.requestUpdate()};willUpdate(){this.hostWrite(()=>{this.label?this.setAttribute("aria-label",this.label):this.removeAttribute("aria-label"),this.tool?this.setAttribute("role","application"):this.removeAttribute("role")})}cancel(){this.#e!==void 0&&(this.#w(),a(this,"office-ink-cancel",{}))}#n(){return Number.isFinite(this.zoom)&&this.zoom>0?this.zoom:1}#o(t){let e=this.getBoundingClientRect(),i=this.#n();return{x:(t.clientX-e.left)/i,y:(t.clientY-e.top)/i}}#M(t){if(this.#e!==void 0||this.#r||t.button!==0)return;if(this.ruler&&this.#v(t))return this.#b(t);if(!this.tool||t.pointerType==="touch"&&!this.touch)return;t.preventDefault(),t.stopPropagation(),this.#e=t.pointerId,this.#a=t.timeStamp,this.setPointerCapture?.(t.pointerId),this.#i=[];let e=this.tool;this.#l=this.ruler&&(e==="pen"||e==="pencil"||e==="highlighter")&&this.#t.near(this.#o(t)),this.#g(t)}#L(t){let e=this.#r;if(e&&t.pointerId===e.id){t.preventDefault();let r=this.#o(t);this.#t.moveTo({x:r.x+e.dx,y:r.y+e.dy}),this.requestUpdate();return}if(t.pointerId!==this.#e)return this.#x(t);t.preventDefault();let i=t.getCoalescedEvents?.()??[];for(let r of i.length?i:[t])this.#g(r)}#g(t){if(this.#i.length>=R)return;let e=this.#l?this.#t.snap(this.#o(t)):this.#o(t),i=t.pointerType==="mouse"?.5:t.pressure||.5;this.#i.push({...e,pressure:i,time:Math.max(0,t.timeStamp-this.#a)}),this.tool==="eraser"&&(this.#s=e,a(this,"office-ink-erase",{...e,radius:g,done:!1})),this.requestUpdate()}#m(t,e){if(this.#r?.id===t.pointerId){this.#r=void 0;return}if(t.pointerId!==this.#e)return;let i=this.#i,r=this.tool;if(this.#e=void 0,this.hasPointerCapture?.(t.pointerId)&&this.releasePointerCapture(t.pointerId),this.#i=[],this.requestUpdate(),e&&t.type==="pointercancel"){a(this,"office-ink-cancel",{});return}if(r==="pen"||r==="pencil"||r==="highlighter")a(this,"office-ink-stroke",{tool:r,samples:i});else if(r==="lasso"&&i.length>2)a(this,"office-ink-lasso",{points:i.map(({x:s,y:h})=>({x:s,y:h}))});else if(r==="eraser"){let s=i.at(-1);s&&a(this,"office-ink-erase",{x:s.x,y:s.y,radius:g,done:!0})}}#x(t){this.tool!=="eraser"||this.#e!==void 0||(this.#s=this.#o(t),this.requestUpdate())}#I(){!this.#s||this.#e!==void 0||(this.#s=void 0,this.requestUpdate())}#w(){this.#e=void 0,this.#r=void 0,this.#l=!1,this.#i=[],this.#s=void 0,this.requestUpdate()}render(){let t=this.#n(),e=this.#i.map(({x:n,y:d})=>`${n*t},${d*t}`).join(" "),i=this.tool,r=i==="pen"||i==="pencil"||i==="highlighter",s=I.test(this.color)?this.color:"#000000",h=Math.max(.5,Number(this.width)||2)*t,l=i==="highlighter"?.4:i==="pencil"?.72:1,o=i==="eraser"?this.#s:void 0;return f`<svg aria-hidden="true">
				${r&&e?c`<polyline class="live" points=${e} stroke=${s} stroke-width=${h} stroke-opacity=${l}></polyline>`:u}${i==="lasso"&&e?c`<polyline class="lasso" points=${e}></polyline>`:u}${o?c`<circle class="eraser" cx=${o.x*t} cy=${o.y*t} r=${g*t}></circle>`:u}</svg
			>${this.ruler&&this.#t.center?f`<svg class="ruler-layer">
							${this.#t.render(t,this.locale||void 0,{keydown:this.#$,wheel:this.#E})}
						</svg>`:u}`}},U=m("office-ui-ink-canvas",()=>D);export{g as a,D as b,U as c};
