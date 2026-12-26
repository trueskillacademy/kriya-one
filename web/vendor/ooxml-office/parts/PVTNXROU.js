import"./46VMBC4N.js";import{a as U,b as pe}from"./54WVCTKB.js";import"./PTGXB3GI.js";import"./ECD4DWX5.js";import{g as Q,h as w,i as ee,j as te,k as re,l as ue,m as ae,n as _}from"./6ZUXJDC3.js";import{b as oe}from"./K7ZJ3STE.js";import"./OHWIV7LB.js";import"./25JKWEP6.js";import"./YXTYJC4C.js";import{B as ce}from"./PBIJMI26.js";import"./DAHXTKHC.js";import"./EXRX5JVK.js";import"./5NIEIW5N.js";import{a as de}from"./DRFX7TJ4.js";import{b as se}from"./MUKL3WUU.js";import"./5UGP6TND.js";import"./BRCJI6ZE.js";import"./B7MZ43VG.js";import"./O3Y6374J.js";import"./Y7QWONCA.js";import"./7RGBMJLA.js";import"./B6LLMZPT.js";import"./4GV2AGQD.js";import"./W6QK4MU5.js";import"./5PGFNYCC.js";import"./ENMIENNU.js";import"./JEHN3IFY.js";import{g as ne,o as ie,p as le}from"./7HGMCL2U.js";import"./RVD4IDIC.js";import"./5C7XULRA.js";import"./4LBHXTQ5.js";import{b as H}from"./VLHGUYIN.js";import{La as z,Ma as X,Sa as Z,Ta as Y,Ua as J,ea as V,fa as K}from"./M5ASCKRP.js";import"./3WQRGNBA.js";import"./KRM4QATO.js";import"./3SNILYA3.js";import"./4UYP6LSP.js";import"./CD6FD27Z.js";import"./DFGVOFOQ.js";import"./GTXINLME.js";function fe(f){let u=f.createElement("div");u.className="office-gradient-stop-track",u.setAttribute("role","group");let i=f.createElement("style");i.textContent=`.office-gradient-stop-track{position:relative;height:40px;margin:12px 7px}
.office-gradient-stop-paint{position:absolute;inset:3px 0 15px;border:1px solid var(--line,#aaa)}
.office-gradient-stop{position:absolute;top:0;width:14px;height:30px;padding:0;border:1px solid var(--line,#888);border-radius:2px;cursor:pointer;touch-action:none}
.office-gradient-stop[aria-pressed=true]{outline:2px solid var(--accent,#217346);outline-offset:2px}
.office-gradient-stop:focus-visible{outline:2px solid var(--accent,#217346);outline-offset:3px}
.office-gradient-stop:disabled{opacity:.5;cursor:default}`;let h=f.createElement("div");h.className="office-gradient-stop-paint";let a,c,t=e=>{let r=`linear-gradient(90deg,${V(e).map(l=>`${l.color} ${l.position}%`).join(",")})`;h.style.background=ne(r)??""},m=()=>{if(!c)return;let e=c;c=void 0,t(a.stops),u.querySelectorAll("button")[e.index]?.style.setProperty("left",`calc(${e.origin}% - 7px)`),a.onPreview?.(e.index,void 0),u.hasPointerCapture?.(e.pointer)&&u.releasePointerCapture(e.pointer)},C=e=>{m(),a=e,u.setAttribute("aria-label",e.label),t(e.stops),u.replaceChildren(i,h,...e.stops.map((r,l)=>{let p=f.createElement("button");return p.type="button",p.className="office-gradient-stop",p.disabled=e.disabled,p.setAttribute("aria-label",e.stopLabel(l)),p.setAttribute("aria-pressed",String(l===e.selected)),p.style.left=`calc(${r.position}% - 7px)`,p.style.backgroundColor=r.color,p.addEventListener("click",()=>{a.disabled||a.onSelect(l)}),p.addEventListener("keydown",x=>{let v=x.key==="ArrowRight"?l+1:x.key==="ArrowLeft"?l-1:void 0;if(v===void 0||a.disabled)return;x.preventDefault();let y=Math.max(0,Math.min(a.stops.length-1,v));a.onSelect(y),u.querySelectorAll("button")[y]?.focus()}),p}))};u.addEventListener("pointerdown",e=>{if(c||!a||e.isPrimary===!1||e.button!==0||a.disabled||!a.onMove)return;let r=e.target.closest("button"),l=Array.from(u.querySelectorAll("button")).indexOf(r);if(l<0)return;e.preventDefault(),a.onSelect(l);let p=h.getBoundingClientRect().width,x=a.stops[l]?.position;if(!(!p||x===void 0)){c={pointer:e.pointerId,index:l,x:e.clientX,width:p,origin:x,value:x};try{u.setPointerCapture?.(e.pointerId)}catch{}u.querySelectorAll("button")[l]?.focus()}}),u.addEventListener("pointermove",e=>{if(!c||e.pointerId!==c.pointer||a.disabled)return;let r=Math.max(0,Math.min(100,Math.round(c.origin+(e.clientX-c.x)/c.width*100)));r!==c.value&&(c.value=r,u.querySelectorAll("button")[c.index]?.style.setProperty("left",`calc(${r}% - 7px)`),t(a.stops.map((l,p)=>p===c.index?{...l,position:r}:l)),a.onPreview?.(c.index,r))}),u.addEventListener("pointerup",e=>{if(!c||e.pointerId!==c.pointer)return;let r=c;m(),!a.disabled&&u.isConnected&&r.value!==r.origin&&a.onMove?.(r.index,r.value)});for(let e of["pointercancel","lostpointercapture"])u.addEventListener(e,r=>{c?.pointer===r.pointerId&&m()});return u.addEventListener("keydown",e=>{e.key==="Escape"&&c&&(e.preventDefault(),e.stopPropagation(),m())}),{element:u,update:C,cancel:m,preview:e=>{t(e);let r=u.querySelectorAll("button");e.forEach((l,p)=>{let x=r[p];x&&(x.style.left=`calc(${l.position}% - 7px)`,x.style.backgroundColor=l.color)})}}}var R=["bg1","tx1","bg2","tx2","accent1","accent2","accent3","accent4","accent5","accent6"],Ce=["darkRed","red","orange","yellow","lightGreen","green","lightBlue","blue","darkBlue","purple"];function ge(f,u){let i=[];if(u){let{lumMod:h,lumOff:a}=le(u);i.push({name:"lumMod",value:String(Math.round(h*1e5))}),a!==void 0&&i.push({name:"lumOff",value:String(Math.round(a*1e5))})}return{kind:"scheme",value:R[f]??"tx1",transforms:i}}function me(f,u){let i=(e,r)=>U(u.locale,e,r),h=ae(u.theme),a=e=>`#${h(e).toLowerCase()}`,c=w("000000");ce(f.defaultView?.customElements);let t=f.createElement("office-ui-color-grid");t.themeColors=R.map(e=>a({kind:"scheme",value:e,transforms:[]})),t.themeNames=R.map((e,r)=>e.startsWith("accent")?i("accent",{n:r-3}):i(e.startsWith("bg")?"background":"text",{n:e.slice(2)})),t.variantLabel=(e,r)=>i(r.kind,{c:e,p:r.percent}),t.standardColors=ie.map((e,r)=>({...e,label:Ce[r]?i(Ce[r]):e.label})),t.themeHeading=i("theme"),t.standardHeading=i("standard"),t.moreLabel=i("more");let m=f.createElement("input");m.type="color",m.hidden=!0;let C=f.createElement("div");return C.append(t,m),t.addEventListener("office-color-pick",e=>{let{color:r,theme:l}=e.detail;l?u.onPick(ge(l.column,l.variant)):/^#[0-9a-f]{6}$/i.test(r)&&u.onPick(w(r.slice(1).toUpperCase()))}),t.addEventListener("office-color-more",()=>{m.value=a(c),m.click()}),m.addEventListener("change",()=>u.onPick(w(m.value.slice(1).toUpperCase()))),{element:C,rgb:h,hexOf:a,update(e,r){c=e,t.label=i(r),m.setAttribute("aria-label",i(r));let l=e.kind==="scheme"?R.indexOf(e.value):-1;t.selectedTheme=l>=0&&!e.transforms.length?{column:l}:null,t.value=a(e)}}}var Ee=10,Ae=54e5;function be(f,u){let i=(n,d)=>U(u.locale,n,d),h=me(f,{locale:u.locale,theme:u.theme,onPick:n=>W(n)}),{rgb:a,hexOf:c}=h,t=[],m=Ae,C=0,e=f.createElement("div");e.className="office-word-art-gradient";let r=f.createElement("label");r.className="office-word-art-check";let l=f.createElement("input");l.type="checkbox",r.append(l,i("gradient"));let p=f.createElement("div");p.className="office-word-art-gradient-panel";let x=fe(f),v=f.createElement("div");v.className="office-word-art-gradient-row";let y=(n,d)=>{let s=f.createElement("label");s.textContent=i(n);let E=f.createElement("input");return E.type="number",E.min="0",E.max=String(d),s.append(E),v.append(s),E},D=y("position",100),S=y("angle",359);S.step="any";let L=n=>{let d=f.createElement("button");return d.type="button",d.textContent=i(n),v.append(d),d},I=L("add"),F=L("remove");p.append(x.element,v),e.append(r,p,h.element);let B=()=>{let n=l.checked&&t.length>1;if(p.hidden=!n,!n){h.update(t[0]?.color??w("000000"),"fill");return}C=Math.max(0,Math.min(t.length-1,C));let d=t[C];x.update({stops:t.map(s=>({position:s.position/1e3,color:c(s.color)})),selected:C,disabled:!1,label:i("stops"),stopLabel:s=>i("stop",{n:s+1,p:Math.round((t[s]?.position??0)/1e3)}),onSelect:s=>{C=s,B()},onMove:(s,E)=>T(s,E)}),D.value=String(Math.round(d.position/10)/100),D.step="any",S.value=String(Math.round(m/600)/100),I.disabled=t.length>=Ee,F.disabled=t.length<=2,h.update(d.color,"color")},g=()=>{B();let[n]=t,d=l.checked?te(t,m,a):n&&ee(n.color,a);d&&u.onChange(d)},P=(n,d)=>{t=t.map((s,E)=>E===n?d:s).map((s,E)=>({item:s,order:E})).sort((s,E)=>s.item.position-E.item.position||s.order-E.order).map(({item:s})=>s),C=t.indexOf(d),g()},T=(n,d)=>{let s=t[n];s&&Number.isFinite(d)&&P(n,{...s,position:Math.round(Math.max(0,Math.min(100,d))*1e3)})},W=n=>{let d=t[C];d&&P(C,{...d,color:n})};return l.addEventListener("change",()=>{if(!l.checked){t=[{position:0,color:t[0]?.color??w("26374A")}],C=0,g();return}t=[{position:0,color:t[0]?.color??w("26374A")},{position:1e5,color:w("FFFFFF")}],C=0,g()}),D.addEventListener("change",()=>{D.value!==""?T(C,Number(D.value)):B()}),S.addEventListener("change",()=>{let n=Number(S.value);S.value!==""&&Number.isFinite(n)&&(m=Math.round((n%360+360)%360*6e4)%216e5),g()}),I.addEventListener("click",()=>{if(t.length>=Ee)return;let n=Math.min(C,t.length-2),d=t[n],s=t[n+1],E={position:Math.round((d.position+s.position)/2),color:w(Q(c(d.color),c(s.color),.5).replace(/^#/,""))};t=[...t.slice(0,n+1),E,...t.slice(n+1)],C=n+1,g()}),F.addEventListener("click",()=>{let n=K(t,C);n&&(t=n,g(),F.disabled&&D.focus())}),{element:e,update(n){({stops:t}=re(n)),m=n.gradient?.angle??Ae,l.checked=!!n.gradient,C=0,B()}}}var ve=`.office-word-art {
	display: grid;
	gap: 12px;
}

.office-word-art input,
.office-word-art textarea,
.office-word-art select {
	padding: 6px 8px;
	font: inherit;
	color: inherit;
	background: var(--office-surface);
	border: 1px solid var(--office-border);
	border-radius: 4px;
}

.office-word-art-choices {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(49px, 1fr));
	gap: 6px;
	max-height: 181px;
	overflow: auto;
}

.office-word-art-choices button {
	padding: 6px 8px;
	font:
		bold 26px Arial,
		sans-serif;
	border: 1px solid var(--office-border);
	border-radius: 4px;
	background: var(--office-surface);
	cursor: pointer;
}

.office-word-art label {
	display: grid;
	gap: 4px;
}

.office-word-art-preview {
	display: grid;
	place-items: center;
	min-height: 80px;
}

.office-word-art-preview svg {
	max-width: 100%;
}

.office-word-art-preview-box {
	position: relative;
	width: 344px;
	max-width: 100%;
	height: 80px;
}

.office-word-art .office-word-art-check {
	display: flex;
	align-items: center;
	gap: 6px;
}

.office-word-art-gradient-panel[hidden] {
	display: none;
}

.office-word-art-gradient-row {
	display: flex;
	flex-wrap: wrap;
	align-items: end;
	gap: 8px;
	margin-bottom: 8px;
}

.office-word-art-gradient-row input {
	width: 72px;
}

.office-word-art-gradient-row button {
	padding: 6px 8px;
	font: inherit;
	color: inherit;
	background: var(--office-surface);
	border: 1px solid var(--office-border);
	border-radius: 4px;
}

.office-word-art-choices button[aria-pressed='true'] {
	border-color: var(--office-accent);
	background: var(--office-accent-soft);
}

@media (forced-colors: active) {
	.office-word-art-choices button[aria-pressed='true'] {
		border-color: Highlight;
		outline: 2px solid Highlight;
		outline-offset: -2px;
	}
}
`,he=["en","fr","de","es","zh-CN","ja","ko"],De={textNoShape:["No Transform","Aucune transformation","Keine Transformation","Sin transformaci\xF3n","\u65E0\u8F6C\u6362","\u5909\u5F62\u306A\u3057","\uBCC0\uD658 \uC5C6\uC74C"],textArchUp:["Arch Up","Arc vers le haut","Bogen aufw\xE4rts","Arco hacia arriba","\u4E0A\u5F27\u5F62","\u4E0A\u30A2\u30FC\u30C1","\uC704\uCABD \uC544\uCE58"],textArchDown:["Arch Down","Arc vers le bas","Bogen abw\xE4rts","Arco hacia abajo","\u4E0B\u5F27\u5F62","\u4E0B\u30A2\u30FC\u30C1","\uC544\uB798\uCABD \uC544\uCE58"],textCircle:["Circle","Cercle","Kreis","C\xEDrculo","\u5706\u5F62","\u30B5\u30FC\u30AF\u30EB","\uC6D0"],textWave1:["Wave 1","Vague 1","Welle 1","Onda 1","\u6CE2\u6D6A 1","\u6CE2 1","\uBB3C\uACB0 1"],textInflate:["Inflate","Gonfler","Aufbl\xE4hen","Inflar","\u81A8\u80C0","\u81A8\u5F35","\uD33D\uCC3D"],textDeflate:["Deflate","D\xE9gonfler","Abflachen","Desinflar","\u6536\u7F29","\u53CE\u7E2E","\uC218\uCD95"],textCurveUp:["Curve Up","Courbe vers le haut","Kurve aufw\xE4rts","Curva hacia arriba","\u4E0A\u66F2\u7EBF","\u4E0A\u30AB\u30FC\u30D6","\uC704\uB85C \uD718\uAE30"],textCurveDown:["Curve Down","Courbe vers le bas","Kurve abw\xE4rts","Curva hacia abajo","\u4E0B\u66F2\u7EBF","\u4E0B\u30AB\u30FC\u30D6","\uC544\uB798\uB85C \uD718\uAE30"],textWave2:["Wave 2","Vague 2","Welle 2","Onda 2","\u6CE2\u6D6A 2","\u6CE2 2","\uBB3C\uACB0 2"],textWave4:["Wave 4","Vague 4","Welle 4","Onda 4","\u6CE2\u6D6A 4","\u6CE2 4","\uBB3C\uACB0 4"],textDoubleWave1:["Double Wave","Double vague","Doppelwelle","Onda doble","\u53CC\u6CE2\u6D6A","\u4E8C\u91CD\u6CE2","\uC774\uC911 \uBB3C\uACB0"],textCanUp:["Can Up","Cylindre vers le haut","Zylinder aufw\xE4rts","Cilindro hacia arriba","\u4E0A\u7F50\u5F62","\u4E0A\u30EF\u30FC\u30D7","\uC704\uCABD \uC6D0\uD1B5"],textCanDown:["Can Down","Cylindre vers le bas","Zylinder abw\xE4rts","Cilindro hacia abajo","\u4E0B\u7F50\u5F62","\u4E0B\u30EF\u30FC\u30D7","\uC544\uB798\uCABD \uC6D0\uD1B5"],textButton:["Button","Bouton","Schaltfl\xE4che","Bot\xF3n","\u6309\u94AE","\u30DC\u30BF\u30F3","\uB2E8\uCD94"],textRingInside:["Ring Inside","Anneau int\xE9rieur","Ring innen","Anillo interior","\u5185\u73AF","\u5185\u5074\u30EA\u30F3\u30B0","\uC548\uCABD \uACE0\uB9AC"],textRingOutside:["Ring Outside","Anneau ext\xE9rieur","Ring au\xDFen","Anillo exterior","\u5916\u73AF","\u5916\u5074\u30EA\u30F3\u30B0","\uBC14\uAE65\uCABD \uACE0\uB9AC"],textCascadeUp:["Cascade Up","Cascade vers le haut","Kaskade aufw\xE4rts","Cascada hacia arriba","\u4E0A\u5C42\u53E0","\u4E0A\u30AB\u30B9\u30B1\u30FC\u30C9","\uC704\uB85C \uACC4\uB2E8\uC2DD"],textCascadeDown:["Cascade Down","Cascade vers le bas","Kaskade abw\xE4rts","Cascada hacia abajo","\u4E0B\u5C42\u53E0","\u4E0B\u30AB\u30B9\u30B1\u30FC\u30C9","\uC544\uB798\uB85C \uACC4\uB2E8\uC2DD"],textTriangle:["Triangle","Triangle","Dreieck","Tri\xE1ngulo","\u4E09\u89D2\u5F62","\u4E09\u89D2","\uC0BC\uAC01\uD615"],textTriangleInverted:["Triangle Inverted","Triangle invers\xE9","Dreieck umgekehrt","Tri\xE1ngulo invertido","\u5012\u4E09\u89D2\u5F62","\u9006\u4E09\u89D2\u5F62","\uC5ED\uC0BC\uAC01\uD615"],textStop:["Stop","Arr\xEAt","Stopp","Parada","\u505C\u6B62","\u505C\u6B62","\uC911\uC9C0"],textChevron:["Chevron","Chevron","Winkel","Chevron","V \u5F62","\u5C71\u5F62","\uAC08\uB9E4\uAE30\uD615 \uC218\uC7A5"],textChevronInverted:["Chevron Inverted","Chevron invers\xE9","Winkel umgekehrt","Chevron invertido","\u5012 V \u5F62","\u9006\u5C71\u5F62","\uC5ED\uAC08\uB9E4\uAE30\uD615 \uC218\uC7A5"],textInflateBottom:["Inflate Bottom","Gonfler en bas","Unten aufbl\xE4hen","Inflar abajo","\u4E0B\u90E8\u81A8\u80C0","\u4E0B\u81A8\u5F35","\uC544\uB798\uCABD \uD33D\uCC3D"],textInflateTop:["Inflate Top","Gonfler en haut","Oben aufbl\xE4hen","Inflar arriba","\u4E0A\u90E8\u81A8\u80C0","\u4E0A\u81A8\u5F35","\uC704\uCABD \uD33D\uCC3D"],textDeflateBottom:["Deflate Bottom","D\xE9gonfler en bas","Unten abflachen","Desinflar abajo","\u4E0B\u90E8\u6536\u7F29","\u4E0B\u53CE\u7E2E","\uC544\uB798\uCABD \uC218\uCD95"],textDeflateTop:["Deflate Top","D\xE9gonfler en haut","Oben abflachen","Desinflar arriba","\u4E0A\u90E8\u6536\u7F29","\u4E0A\u53CE\u7E2E","\uC704\uCABD \uC218\uCD95"],textSlantUp:["Slant Up","Inclinaison vers le haut","Schr\xE4g aufw\xE4rts","Inclinar hacia arriba","\u4E0A\u503E\u659C","\u53F3\u4E0A\u304C\u308A","\uC704\uB85C \uAE30\uC6B8\uC774\uAE30"],textSlantDown:["Slant Down","Inclinaison vers le bas","Schr\xE4g abw\xE4rts","Inclinar hacia abajo","\u4E0B\u503E\u659C","\u53F3\u4E0B\u304C\u308A","\uC544\uB798\uB85C \uAE30\uC6B8\uC774\uAE30"],textFadeRight:["Fade Right","Fondu vers la droite","Nach rechts verblassen","Desvanecer a la derecha","\u53F3\u6E10\u9690","\u53F3\u3059\u307C\u307E\u308A","\uC624\uB978\uCABD \uC6D0\uADFC"],textFadeLeft:["Fade Left","Fondu vers la gauche","Nach links verblassen","Desvanecer a la izquierda","\u5DE6\u6E10\u9690","\u5DE6\u3059\u307C\u307E\u308A","\uC67C\uCABD \uC6D0\uADFC"],textFadeUp:["Fade Up","Fondu vers le haut","Nach oben verblassen","Desvanecer hacia arriba","\u4E0A\u6E10\u9690","\u4E0A\u3059\u307C\u307E\u308A","\uC704\uCABD \uC6D0\uADFC"],textFadeDown:["Fade Down","Fondu vers le bas","Nach unten verblassen","Desvanecer hacia abajo","\u4E0B\u6E10\u9690","\u4E0B\u3059\u307C\u307E\u308A","\uC544\uB798\uCABD \uC6D0\uADFC"],textArchUpPour:["Arch Up Pour","Arc vers le haut vers\xE9","Bogen aufw\xE4rts gie\xDFen","Arco hacia arriba vertido","\u4E0A\u5F27\u5F62\u503E\u6CFB","\u4E0A\u30A2\u30FC\u30C1 (\u30DD\u30A2)","\uC704\uCABD \uC544\uCE58(\uCC44\uC6B0\uAE30)"],textArchDownPour:["Arch Down Pour","Arc vers le bas vers\xE9","Bogen abw\xE4rts gie\xDFen","Arco hacia abajo vertido","\u4E0B\u5F27\u5F62\u503E\u6CFB","\u4E0B\u30A2\u30FC\u30C1 (\u30DD\u30A2)","\uC544\uB798\uCABD \uC544\uCE58(\uCC44\uC6B0\uAE30)"],textCirclePour:["Circle Pour","Cercle vers\xE9","Kreis gie\xDFen","C\xEDrculo vertido","\u5706\u5F62\u503E\u6CFB","\u5186 (\u30DD\u30A2)","\uC6D0(\uCC44\uC6B0\uAE30)"],textButtonPour:["Button Pour","Bouton vers\xE9","Schaltfl\xE4che gie\xDFen","Bot\xF3n vertido","\u6309\u94AE\u503E\u6CFB","\u30DC\u30BF\u30F3 (\u30DD\u30A2)","\uB2E8\uCD94(\uCC44\uC6B0\uAE30)"],textDeflateInflate:["Deflate Inflate","D\xE9gonfler et gonfler","Abflachen und aufbl\xE4hen","Desinflar e inflar","\u7F29\u5C0F\u5E76\u81A8\u80C0","\u51F9\u30EC\u30F3\u30BA \u4E0B\u51F8\u30EC\u30F3\u30BA","\uC624\uBAA9\uD558\uAC8C \uBCFC\uB85D\uD558\uAC8C"],textDeflateInflateDeflate:["Deflate Inflate Deflate","D\xE9gonfler, gonfler, d\xE9gonfler","Abflachen, aufbl\xE4hen, abflachen","Desinflar, inflar y desinflar","\u7F29\u5C0F\u3001\u81A8\u80C0\u3001\u7F29\u5C0F","\u51F9\u30EC\u30F3\u30BA \u4E0B\u51F8\u30EC\u30F3\u30BA \u51F9\u30EC\u30F3\u30BA","\uC624\uBAA9\uD558\uAC8C \uBCFC\uB85D\uD558\uAC8C \uC624\uBAA9\uD558\uAC8C"],textPlain:["Plain","Simple","Einfach","Simple","\u666E\u901A","\u6A19\u6E96","\uC77C\uBC18"]};function Be(f,u){let i=he.indexOf(H(u,he,"en"));return De[f]?.[i]??f}var we=0,Fe=344,ye=80;function ze(f,u,i,h){let a=f.ownerDocument,c=a.defaultView?.customElements;se(c),de(c);let t=a.createElement("office-ui-dialog");t.heading=u.heading,t.closeLabel=u.close;let m=a.createElement("style");m.textContent=ve;let C=a.createElement("div");C.className="office-word-art";let e=i?.text.split(`
`).length??1,r=a.createElement(e>1?"textarea":"input");"rows"in r?r.rows=Math.min(e,6):r.type="text",r.setAttribute("aria-label",u.text),r.value=i?.text??u.placeholder;let l=r.value;r.addEventListener("focus",()=>r.select(),{once:!0});let p=a.createElement("div");p.className="office-word-art-choices";let x=a.createElement("label");x.textContent=u.transform;let v=a.createElement("select"),y=i?.style.warp?.preset??"textNoShape";for(let B of new Set([...Z(),y])){let g=a.createElement("option");g.value=B,g.textContent=Be(B,u.locale),v.append(g)}v.value=y,x.append(v);let D=a.createElement("div");D.className="office-word-art-preview";let S=`office-word-art-preview-${++we}`,L=a.createElement("office-ui-dialog-footer");L.slot="footer";let I=a.createElement("div");I.className="office-word-art-preview-box";let F=a.createElement("div");return F.setAttribute("role","img"),F.setAttribute("aria-label",u.preview),I.append(F),D.append(I),t.append(m,C,L),new Promise(B=>{let g=[...X],P=i?.style.warp,T,W=be(a,{locale:u.locale,theme:h,onChange:o=>{T=o,N()}}),n=pe(a,{locale:u.locale,onPreview:o=>{let b=s();b&&j({...b,style:{...b.style,warp:o}})},onCommit:o=>{P=o,N()}});I.append(n.element),C.append(r,p,W.element,x,D);let d=i?g.findIndex(o=>z(o,i.style)):0;i&&d<0&&(d=g.push(i.style)-1);let s=()=>{let o=e>1?r.value:r.value.trim(),b=i&&r.value===l?i.text:o,A=g[d];if(!A||!b.trim())return;let{warp:M,...k}=A,{fill:$,fillColor:ke,gradient:Se,...xe}=k,q=T?{...xe,...T}:k,O=v.value;return O==="textNoShape"?{text:b,style:q}:(P?.preset!==O&&(P=i?.style.warp?.preset===O?i.style.warp:{preset:O,guides:[]}),{text:b,style:{...q,warp:P}})},E=()=>{let o=s();o&&(B(o),t.close())},j=o=>{F.innerHTML=o?J({id:S,style:_(o.style,h),lines:o.text.split(`
`),width:Fe,height:ye,fontPx:32,wrap:!1}):"",oe(F)},N=()=>{let o=s();j(o),n.update(o?.style.warp);for(let[b,A]of Array.from(p.querySelectorAll("button")).entries())A.setAttribute("aria-pressed",String(b===d)),A.tabIndex=b===d?0:-1;L.state={actions:[{id:"cancel",label:u.cancel},{id:"confirm",label:u.confirm,variant:"primary",disabled:!r.value.trim()}]}},G=()=>{T=void 0;let o=g[d];o&&W.update(o),N()};g.forEach((o,b)=>{let A=a.createElement("button");A.type="button",A.setAttribute("aria-label",u.style(b+1)),A.textContent="Aa";let M=_(o,h);A.style.color=`#${M.fill}`;let k=ue(M);k&&(A.style.backgroundImage=`linear-gradient(${k.angle/6e4+90}deg, ${k.stops.map($=>`#${$.color} ${$.offset*100}%`).join(", ")})`,A.style.backgroundClip="text",A.style.webkitTextFillColor="transparent"),o.outline&&(A.style.webkitTextStroke=`1px #${o.outline}`),A.style.textShadow=Y(o,.7)??"",A.addEventListener("click",()=>{d=b,G()}),p.append(A)}),r.addEventListener("input",N),v.addEventListener("change",N),p.addEventListener("keydown",o=>{let b=a.defaultView?.getComputedStyle(p).gridTemplateColumns.split(" ").length??1,A={ArrowLeft:-1,ArrowRight:1,ArrowUp:-b,ArrowDown:b},M=Object.entries(A).find(([k])=>k===o.key)?.[1];M===void 0&&o.key!=="Home"&&o.key!=="End"||(o.preventDefault(),d=o.key==="Home"?0:o.key==="End"?g.length-1:Math.max(0,Math.min(g.length-1,d+(M??0))),G(),p.querySelectorAll("button")[d]?.focus())}),r.addEventListener("keydown",o=>{o.key!=="Enter"||o.isComposing||(e===1||o.ctrlKey||o.metaKey)&&(o.preventDefault(),E())}),L.addEventListener("office-dialog-footer-request",o=>{o.detail.id==="confirm"?E():t.close()}),t.addEventListener("office-dialog-close",()=>{B(void 0),queueMicrotask(()=>t.remove())}),G(),f.append(t),t.show()})}export{ze as pickWordArt};
