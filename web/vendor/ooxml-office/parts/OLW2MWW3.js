import{a as z}from"./PJ6K7YFZ.js";import"./DRFX7TJ4.js";import"./MUKL3WUU.js";import"./5UGP6TND.js";import"./BRCJI6ZE.js";import"./B7MZ43VG.js";import{j as E}from"./Y7QWONCA.js";import"./7RGBMJLA.js";import"./ENMIENNU.js";import"./JEHN3IFY.js";import"./RVD4IDIC.js";import"./5C7XULRA.js";import{db as y,fb as C}from"./4LBHXTQ5.js";import{Za as k}from"./M5ASCKRP.js";import"./3WQRGNBA.js";import"./4UYP6LSP.js";import"./CD6FD27Z.js";import"./GTXINLME.js";var M=`.office-local-object-picker {
	display: grid;
	min-inline-size: 0;
	justify-items: start;
	gap: var(--office-space-2);
	font: var(--office-font-size) / var(--office-line-height) var(--office-font);
	color: var(--office-foreground);
}

.office-local-object-picker > button {
	box-sizing: border-box;
	max-inline-size: 100%;
	min-block-size: var(--office-control-height-lg);
	padding: var(--office-space-1-5) var(--office-space-3-5);
	border: var(--office-border-width) solid var(--office-control-border);
	border-radius: var(--office-radius-md);
	background: var(--office-surface);
	color: var(--office-foreground);
	font: inherit;
	font-weight: var(--office-font-weight-medium);
	overflow-wrap: anywhere;
	cursor: pointer;
	touch-action: manipulation;
}

.office-local-object-picker > button:hover:not(:disabled, [aria-disabled='true']) {
	background: var(--office-selected);
}

.office-local-object-picker > button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}

.office-local-object-picker > button:is(:disabled, [aria-disabled='true']) {
	opacity: 0.55;
	cursor: not-allowed;
}

.office-local-object-picker > p {
	margin: 0;
	color: var(--office-muted-foreground);
}

.office-local-object-picker > [role='status'] {
	min-inline-size: 0;
	max-inline-size: 100%;
	overflow-wrap: anywhere;
}

.office-local-object-picker > [role='alert'] {
	color: var(--office-danger);
	overflow-wrap: anywhere;
}

.office-local-object-picker > [role='alert']:empty {
	position: absolute;
}

@media (pointer: coarse), (max-width: 767px) {
	.office-local-object-picker > button {
		min-block-size: var(--office-target-size-touch);
	}
}

@media (forced-colors: active) {
	.office-local-object-picker > button {
		border-color: ButtonText;
		background: ButtonFace;
		color: ButtonText;
	}

	.office-local-object-picker > button:focus-visible {
		outline-color: Highlight;
	}
}
`,S=E(M),T={model3d:".glb,.obj,.stl,.ply,.3mf,.mtl,.png,.jpg,.jpeg",object:".docx,.xlsx,.pptx"},U={model3d:"GLB, OBJ, STL, PLY, 3MF",object:"DOCX, XLSX, PPTX"};function G(a,t,e,o=y){let i=a.ownerDocument,d=i.createElement("div");d.className="office-local-object-picker";let v=i.createElement("style");v.textContent=S;let l=i.createElement("button");l.type="button",l.textContent=e.browse;let r=i.createElement("input");r.type="file",r.hidden=!0,r.setAttribute("aria-label",e.browse),r.accept=T[t],r.multiple=t==="model3d";let s=i.createElement("p");s.textContent=U[t];let u=i.createElement("p");u.textContent=e.hint??"",u.hidden=!e.hint;let h=i.createElement("div");h.setAttribute("role","status");let j=i.createElement("div"),x=i.createElement("div");h.append(j,x);let p=i.createElement("div");return p.setAttribute("role","alert"),d.append(v,l,r,s,u,h,p),new Promise(w=>{let n=!1,b,f=z(a,d,()=>{P()},()=>{w(void 0),f.dialog.remove()});function m(){l.disabled=n&&t==="object",l.setAttribute("aria-disabled",String(n)),d.setAttribute("aria-busy",String(n)),f.sync(e.heading,e.close,e.cancel,e.insert,!n&&(t==="model3d"?!!b:!!r.files?.length))}async function O(c){if(b=void 0,!c.length)return m();n=!0,m();try{let{item:g,partial:B}=await _(i,c,o);b=g,B&&(x.textContent=e.partial??"")}catch{p.textContent=e.error}finally{n=!1,m()}}async function P(){if(b){w(b),f.dialog.close();return}let c=r.files?.[0];if(!(!c||n||t==="model3d")){n=!0,p.textContent="",m();try{if(c.size>o)throw new Error(e.error);let g=await I(i,c);f.dialog.open&&f.dialog.isConnected&&(w(g),f.dialog.close())}catch{p.textContent=e.error}finally{n=!1,m(),f.dialog.isConnected||w(void 0)}}}l.addEventListener("click",()=>{n||r.click()}),r.addEventListener("change",()=>{let c=Array.from(r.files??[]);j.textContent=c.map(({name:g})=>g).join(", "),x.textContent="",p.textContent="",t==="model3d"?O(c):m()}),m(),f.dialog.show()})}async function _(a,t,e){if(t.reduce((s,u)=>s+u.size,0)>Math.min(e,y))throw new Error("Invalid file size");let[{importModel:o},i]=await Promise.all([import("./VA67F457.js"),Promise.all(t.map(async s=>({name:s.name,bytes:new Uint8Array(await s.arrayBuffer())})))]),{name:d,glb:v,metersPerModelUnit:l,losses:r}=await o(i);return{item:{kind:"model3d",name:d,bytes:new Uint8Array(v).buffer,mime:k,metersPerModelUnit:l,preview:L(a,A(d).toUpperCase())},partial:r.materials||r.geometry}}var A=a=>a.split(".").pop()?.toLowerCase()??"";async function I(a,t){if(t.size<1||t.size>y)throw new Error("Invalid file size");let e=await t.arrayBuffer(),o=await C(e,A(t.name));return{kind:"object",name:t.name,bytes:e,format:o,preview:L(a,o.extension.toUpperCase())}}function J(a){let t=atob(a.preview.slice(22));return Uint8Array.from(t,e=>e.charCodeAt(0))}function L(a,t){let e=a.createElement("canvas");e.width=160,e.height=160;let o=e.getContext("2d");if(!o)throw new Error("Could not render object preview");return o.fillStyle="#f1f5f9",o.fillRect(18,12,124,136),o.strokeStyle="#334155",o.lineWidth=3,o.strokeRect(18,12,124,136),o.fillStyle="#334155",o.font="bold 24px sans-serif",o.textAlign="center",o.fillText(t,80,88,110),e.toDataURL("image/png")}export{J as localObjectIconBytes,G as pickLocalModelObject};
