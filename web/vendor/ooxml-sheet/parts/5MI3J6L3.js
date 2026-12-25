import{r as C}from"./O7W4WAPZ.js";import"./77SRD3LN.js";import"./WBJTI4A7.js";import"./FPOSPAPY.js";import"./H7CAW3Z5.js";import"./ZPDRZEJ2.js";import"./DRATAJNX.js";import"./I7MNMJLW.js";import"./CY7UUNM7.js";import"./W6QK4MU5.js";import"./SXVLHV3B.js";import"./ENMIENNU.js";import"./JEHN3IFY.js";import"./2Y76JGXG.js";import"./KKV32GM5.js";import"./ZC5SMXVD.js";import"./ZDZ7KNHM.js";import"./GUHAK2HT.js";import"./UDM24TQX.js";import{g as D}from"./ZTFYNCTA.js";import"./23FNGJ3B.js";import"./D7XDBC6V.js";import"./JYI6X5J5.js";import"./M3UASABI.js";import"./4NTTBJ2S.js";import"./4WR3M6MT.js";import"./AQ64BVS7.js";import"./K37YVQQW.js";import"./C6ZOEQLR.js";import{Ac as b,Lb as A,Mb as M,Wa as $,d as x,n as L,ra as S,yc as T,zc as z}from"./VEL3MWQS.js";import"./QU73UIDQ.js";import"./Y7QWONCA.js";import"./VDOO5RXB.js";import"./MNSOM234.js";import"./UBX72YQ5.js";import"./RVD4IDIC.js";import"./5C7XULRA.js";import"./HPT6BBQU.js";import"./6CY2GSPT.js";import"./257NXJ7Y.js";import"./227GOJ4F.js";import"./EAHOEAIH.js";import"./K35ZFDXT.js";import"./CV5ADW2Z.js";import"./4SJCSHNZ.js";import"./GVKDMBLP.js";import"./Y4GBFM6C.js";import"./QQ6E5KSS.js";import"./ZHXBJPSN.js";import"./NECMSA3Q.js";import"./IBRD6WMM.js";import"./K2VQH6LW.js";import"./P4UBZZDL.js";import"./RKADTI5I.js";import"./IVCQA56E.js";import"./BNTRLYNQ.js";import"./ZSOXUBNF.js";import"./V2KEP256.js";import"./HMJI3FYI.js";import"./6HBG7LLQ.js";import"./XJADNRXL.js";import"./TFSK6YCG.js";import"./6EAHAM7U.js";import"./ID5BJTFW.js";import"./DRHIO45N.js";import"./5DSTU5PN.js";import"./6EN7WWFQ.js";import"./OB6SQB3C.js";import"./Y4KSPCO2.js";import"./BCB4IQBV.js";import"./POCYV3BA.js";import"./HESF4YNR.js";import"./Q2TIT22Q.js";import"./4XVIHAN6.js";import"./HOCVHMUN.js";import"./HQUHOM4U.js";import"./IE4XX5GD.js";import"./OG3YCRFZ.js";import"./WVO4DMLA.js";import"./HU6FIZN6.js";import"./M5JATEYU.js";import"./6CO7SMW6.js";import"./IAN7JBBR.js";import"./V6QR7DDW.js";import"./TOMXDZZS.js";import"./ELI7NQTW.js";import"./KW5AJLYC.js";import"./GIBQ3HHB.js";import"./6AS6FRMW.js";import"./UT4337JZ.js";import"./PZFOZL65.js";import"./QZI36P5E.js";import"./DFGVOFOQ.js";import"./CD6FD27Z.js";import"./GTXINLME.js";var P=16,H=64,y=(e,t,o)=>Math.round(Math.min(Math.max(e,t),Math.max(t,o)));function W(e,t){let o=t.shiftKey?H:P,i=e.inverted?-o:o,l=e.orientation==="vertical"?{ArrowRight:i,ArrowLeft:-i}:{ArrowDown:i,ArrowUp:-i};if(t.key==="Home")return e.min;if(t.key==="End")return e.max;let n=l[t.key];return n===void 0?null:y(e.value+n,e.min,e.max)}var f=20;function I(e){let[t]=e;if(!(!t||e.length!==2))return t.width===100?"horizontal":t.height===100?"vertical":void 0}function X(e,t,o,i,l){let n=o==="vertical",[h,s]=n?["left","width"]:["top","height"],r=e.ownerDocument.createElement("div"),d=a=>{i=Math.min(Math.max(a,f),100-f),t[0].style[s]=`${i}%`,t[1].style[h]=`${i}%`,t[1].style[s]=`${100-i}%`,r.style[h]=`${i}%`,r.setAttribute("aria-valuenow",String(Math.round(i))),l(i)},c=()=>{let a=(n?e.clientWidth:e.clientHeight)||1,v=a*f/100;return{size:a,value:a*i/100,min:v,max:a-v}};return r.className="xve-window-divider",r.tabIndex=0,r.setAttribute("role","separator"),r.setAttribute("aria-orientation",o),r.setAttribute("aria-valuemin",String(f)),r.setAttribute("aria-valuemax",String(100-f)),r.addEventListener("keydown",a=>{let{size:v,...u}=c(),m=W({orientation:o,label:"",controls:"",change(){},...u},a);m!==null&&(a.preventDefault(),a.stopPropagation(),d(m/v*100))}),r.addEventListener("pointerdown",a=>{if(a.button!==0)return;a.preventDefault(),r.focus(),r.setPointerCapture?.(a.pointerId);let v=n?a.clientX:a.clientY,{size:u,value:m,min:p,max:g}=c(),k=E=>{let O=(n?E.clientX:E.clientY)-v;d(y(m+O,p,g)/u*100)},w=()=>{r.removeEventListener("pointermove",k),r.removeEventListener("pointerup",w),r.removeEventListener("pointercancel",w)};r.addEventListener("pointermove",k),r.addEventListener("pointerup",w),r.addEventListener("pointercancel",w)}),d(i),e.append(r),r}var N=e=>e?.kind;function K(e,t,o,i){let l=()=>b(e.workbook()?.sheets??[],i.sheet),n=e.workbook()?.sheets[l()],h=i.sheet===n?i.selection:void 0,s=new Set,r,d=Object.assign(Object.create(e),{activeSheet:l,windowViews:()=>o,selection:M(h?{...h,sheet:l()}:A(l(),e.workbook(),n&&(o?.viewOf(n)??n.view))),readOnly:()=>!0,grid:()=>r,attachGrid:p=>{r=p},onModelChange(p){return s.add(p),()=>{s.delete(p)}},requestRender:()=>{},emit:()=>!0,macroShortcut:()=>{},runAssignedMacro:()=>!1,remoteSelections:()=>[],commands:L(()=>d),dialogs:$(()=>d)});x(d).rules=x(e).rules;let c=C(d,t),a=t.querySelector(".xg-scroller");t.querySelector(".xg-root")?.removeAttribute("part");let v=p=>{for(let g of[...s])g(p)};v({kind:"window",place:i});let u=()=>{i.scrollLeft=a.scrollLeft,i.scrollTop=a.scrollTop};a.addEventListener("scroll",u,{passive:!0});let m=e.onModelChange(p=>{N(p)!=="window"&&N(p)!=="sheet"&&v(p)});return{scroller:a,destroy(){u(),a.removeEventListener("scroll",u),m(),c()}}}function R(e,t){let o=new Map([e,t].map(s=>[s,{left:s.scrollLeft,top:s.scrollTop}])),i=s=>o.set(s,{left:s.scrollLeft,top:s.scrollTop}),l=(s,r)=>()=>{let d=o.get(s),c=s.scrollLeft-d.left,a=s.scrollTop-d.top;i(s),c&&(r.scrollLeft+=c),a&&(r.scrollTop+=a),(c||a)&&i(r)},n=l(e,t),h=l(t,e);return e.addEventListener("scroll",n,{passive:!0}),t.addEventListener("scroll",h,{passive:!0}),()=>{e.removeEventListener("scroll",n),t.removeEventListener("scroll",h)}}var Y=`/* Several windows on one workbook (View > Window), in the place of the single grid. */
.xve-windows {
	position: relative;
	flex: 1;
	min-height: 0;
	min-width: 0;
	overflow: hidden;
	background: var(--chrome);
}
.xve-window {
	position: absolute;
	display: flex;
	flex-direction: column;
	box-sizing: border-box;
	overflow: hidden;
	border: 1px solid var(--line);
	background: var(--xve-sheet-bg, var(--office-paper));
}
.xve-window[data-active] {
	border-color: var(--accent, currentColor);
}
.xve-window-caption {
	display: flex;
	flex: none;
	align-items: center;
	height: 24px;
	background: var(--chrome);
	color: var(--ink);
}
.xve-window[data-active] > .xve-window-caption {
	font-weight: 600;
}
.xve-window-caption button {
	height: 24px;
	padding: 0 8px;
	border: 0;
	background: none;
	color: inherit;
	font: inherit;
	cursor: pointer;
}
.xve-window-caption button:hover {
	background: var(--xl-soft);
}
.xve-window-title {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-align: start;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.xve-window-divider {
	position: absolute;
	z-index: 2;
	touch-action: none;
}
.xve-window-divider[aria-orientation='horizontal'] {
	inset-inline: 0;
	height: 6px;
	margin-top: -3px;
	cursor: row-resize;
}
.xve-window-divider[aria-orientation='vertical'] {
	top: 0;
	bottom: 0;
	width: 6px;
	margin-left: -3px;
	cursor: col-resize;
}
.xve-window-divider:hover,
.xve-window-divider:focus-visible {
	outline: none;
	background: var(--accent, currentColor);
}
.xve-window-body {
	position: relative;
	display: flex;
	flex: 1;
	min-height: 0;
	min-width: 0;
}
`,q=16,J=class{#r;#o;#i;#e;#t;#h=new Map;#l=[];#s;#d;constructor(e){this.#r=e;let t=e.gridHost.ownerDocument;this.#o=t.createElement("div"),this.#o.className="xve-windows",this.#e={views:void 0,place:this.#u(),hidden:!1},this.#i=[this.#e],e.core.host.addEventListener("editor-state-change",this.#p)}get list(){return this.#i}get active(){return this.#e}get visible(){return this.#i.filter(e=>!e.hidden)}get hidden(){return this.#i.filter(e=>e.hidden)}get sideBySide(){return this.#t?.pair!==void 0}get scrollTogether(){return this.#t?.pair?.sync===!0}set scrollTogether(e){let t=this.#t?.pair;t&&(t.sync=e,this.#w())}title(e){let t=this.#r.core.fileName;return this.#i.length>1?`${t}:${this.#i.indexOf(e)+1}`:t}open(){let{core:e}=this.#r,{workbook:t}=e;if(!t||this.#i.length>=q||!this.#n())return!1;let o=new T(l=>e.workbook?.sheets[l],(l,n)=>e.notifyModel({kind:"view",label:n,sheet:l,structural:!0,viewOnly:!0}));for(let l of t.sheets)o.copy(l,S(e.ctx,l));let i={views:o,place:{...this.#e.place},hidden:!1};return this.#i.push(i),this.#t?.pair?this.#t=void 0:this.#t?.order.push(i),this.#a(i),!0}activate(e){if(e===this.#e)return this.#r.core.ctx.grid()?.focus(),!0;if(!this.#i.includes(e)||!this.#n())return!1;e.hidden=!1;let t=this.#t;return t&&!t.order.includes(e)&&(t.pair?this.#t=void 0:t.order.push(e)),this.#a(e),!0}hide(){return this.#m(this.#e,()=>{this.#e.hidden=!0})}close(e){if(!e.views||!this.#i.includes(e))return!1;let t=()=>{this.#i=this.#i.filter(o=>o!==e),e.views?.release()};if(e.hidden)t();else if(!this.#m(e,t))return this.activate(this.#i.find(o=>o!==e))&&this.close(e);return!0}arrange(e){let t=this.#g(),o=t.length===2?this.#t?.pair:void 0;this.#c({arrangement:e,order:t,...o?{pair:{...o,share:50}}:{}})}compare(e){this.#c(e&&e!==this.#e?{arrangement:"horizontal",order:[this.#e,e],pair:{sync:!0,share:50}}:void 0)}resetPositions(){let e=this.#t;e?.pair&&this.#c({...e,arrangement:"horizontal",pair:{...e.pair,share:50}})}keepActiveSheet(){let{workbook:e}=this.#r.core,[t]=this.#i;e&&t&&t!==this.#e&&(e.activeSheet=b(e.sheets,t.place.sheet))}destroy(){this.#r.core.host.removeEventListener("editor-state-change",this.#p),this.#f();for(let{views:e}of this.#i)e?.release();this.#o.replaceWith(this.#r.gridHost)}#g(){return[this.#e,...this.visible.filter(e=>e!==this.#e)]}#v(){return this.#r.gridHost.querySelector(".xg-scroller")}#u(){let{core:e}=this.#r,t=this.#v();return{sheet:e.workbook?.sheets[e.activeSheet],scrollLeft:t?.scrollLeft??0,scrollTop:t?.scrollTop??0,selection:e.selection.get()}}#n(){let{core:e,gridHost:t}=this.#r,o=e.ctx.grid();if(o?.isEditing()&&!o.commitEdit())return!1;let i=t.getRootNode().activeElement;return i?.closest(".xpl-root")&&i.blur(),o?.closePopups?.(),this.#e.place=this.#u(),!0}#c(e){this.#n()&&(this.#t=e,this.#a(this.#e))}#m(e,t){let o=this.visible.find(l=>l!==e);if(!o||!this.#n())return!1;t();let i=this.#t;return i&&(i.order=i.order.filter(l=>l!==e),(i.pair||i.order.length<2)&&(this.#t=void 0)),this.#a(e===this.#e?this.#t?.order[0]??o:this.#e),!0}#a(e){let{core:t}=this.#r;this.#e=e,this.#x(),t.enterWindow(e.views,e.place),this.#w(),t.ctx.grid()?.focus()}#f(){this.#s?.(),this.#s=void 0;for(let e of this.#l)e.destroy();this.#l=[],this.#d=void 0,this.#h.clear()}#x(){let{gridHost:e}=this.#r;if(this.#f(),this.#i.length===1){this.#o.isConnected&&this.#o.replaceWith(e);return}D(this.#r.core.ctx.root,"xve-windows",Y),this.#o.isConnected||e.replaceWith(this.#o);let t=this.#t?.order??[this.#e],o=z(t.length,this.#t?.arrangement??"tiled"),i=t.map((s,r)=>{let{box:d,body:c}=this.#b(s),a=o[r];return d.style.left=`${a.left}%`,d.style.top=`${a.top}%`,d.style.width=`${a.width}%`,d.style.height=`${a.height}%`,d.style.zIndex=s===this.#e?"1":"0",{window:s,box:d,body:c}}),l=i.map(({box:s})=>s);this.#o.replaceChildren(...l);let n=this.#t?.pair,h=n&&I(o);h&&(this.#d=X(this.#o,l,h,n.share,s=>{n.share=s}));for(let{window:s,body:r}of i)s===this.#e?r.append(e):this.#l.push(K(this.#r.core.ctx,r,s.views,s.place));this.#p()}#b(e){let t=this.#o.ownerDocument,o=e===this.#e,i=t.createElement("section");i.className="xve-window",i.toggleAttribute("data-active",o);let l=t.createElement("div");l.className="xve-window-caption";let n=t.createElement("button");n.type="button",n.className="xve-window-title",o&&n.setAttribute("aria-current","true"),n.addEventListener("click",()=>this.activate(e)),l.append(n);let h;e.views&&(h=t.createElement("button"),h.type="button",h.textContent="\xD7",h.addEventListener("click",r=>{r.stopPropagation(),this.close(e)}),l.append(h));let s=t.createElement("div");return s.className="xve-window-body",i.append(l,s),o||(s.inert=!0,i.addEventListener("pointerdown",r=>{r.button!==0||l.contains(r.target)||(r.preventDefault(),this.activate(e))}),i.addEventListener("wheel",r=>{let d=s.querySelector(".xg-scroller");if(!d||r.ctrlKey)return;r.preventDefault();let c=r.deltaMode===1?40:1,a=r.shiftKey&&!r.deltaX;d.scrollLeft+=(a?r.deltaY:r.deltaX)*c,d.scrollTop+=(a?0:r.deltaY)*c},{passive:!1})),this.#h.set(e,{box:i,title:n,...h?{close:h}:{}}),{box:i,body:s}}#w(){this.#s?.(),this.#s=void 0;let e=this.#v(),t=this.#l[0]?.scroller;this.scrollTogether&&e&&t&&(this.#s=R(e,t))}#p=()=>{let{ctx:e}=this.#r.core;this.#d?.setAttribute("aria-label",e.t("Resize the windows"));for(let[t,{box:o,title:i,close:l}]of this.#h){let n=this.title(t);i.textContent!==n&&(i.textContent=n),i.title=n,o.setAttribute("aria-label",n);let h=e.t("Close");l?.setAttribute("aria-label",`${h} ${n}`),l&&(l.title=h)}}};export{q as MAX_WINDOWS,J as WorkbookWindows};
