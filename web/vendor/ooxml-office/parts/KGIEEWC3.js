import{a as O,b as x,c as q,d as H,e as F}from"./5J7RWCEK.js";import{d as z}from"./67WZVRRH.js";import{a as L}from"./WAYEBWCM.js";import{c as U}from"./7EF7TCKR.js";import{e as A}from"./CI53Y46J.js";import{h as D,l as T}from"./LQT7J3TJ.js";import{g as M}from"./2BM6P2OY.js";import"./XYJX4H5K.js";import"./5TS5OXTT.js";import{a as _,b as N}from"./GJEEXF45.js";import"./RU4CZU7U.js";import{b as s,f as h}from"./5C7XULRA.js";import"./VLHGUYIN.js";import"./GTXINLME.js";function W(e,i,t){let{manifest:r}=i,o=e.querySelector("[data-office-add-in-status]");o||(o=e.ownerDocument.createElement("div"),o.dataset.officeAddInStatus="",o.setAttribute("role","status"),o.style.cssText="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)",e.append(o)),o.textContent="";let a=o;if(e.ownerDocument.defaultView?.requestAnimationFrame(()=>{a.textContent=t("{name} installed.").replace("{name}",r.name)}),U(e.ownerDocument))return!1;let c=e.querySelector("office-ui-ribbon, pptx-ui-ribbon-tabs"),p=`${H}${r.id}.`,n=[...c?.shadowRoot?.querySelectorAll('[role="tab"]')??[]].find(({dataset:f})=>f.tab?.startsWith(p));return n?(n.click(),n.focus(),!0):!1}var P=/^WA\d{1,16}$/i;function G(e){let i=e.trim();if(P.test(i))return i.toUpperCase();if(i.length>2048||!/^https:\/\//i.test(i)||/[\\\s]/.test(i))return;let t;try{t=new URL(i)}catch{return}if(t.username||t.password||t.port||i.split("/")[2]?.includes("@"))return;let r=t.pathname.split("/").filter(Boolean).at(-1)??"",o=(()=>{switch(t.hostname){case"appsource.microsoft.com":case"marketplace.microsoft.com":return/\/(?:product|marketplace\/apps)\/office\//i.test(t.pathname)?[r]:[];case"store.office.com":return/\/app\.aspx$/i.test(t.pathname)?t.searchParams.getAll("assetid"):[];case"go.microsoft.com":return/^\/fwlink\/?$/i.test(t.pathname)?t.searchParams.getAll("templateid"):[];default:return[]}})(),[a]=o;if(o.length===1&&a&&P.test(a))return a.toUpperCase()}var X={word:"Word",excel:"Excel",powerpoint:"PowerPoint"};function B(e,i){let{manifest:t}=e,{permissions:r,origins:o}=q(e,void 0,i),a=t.icons.slice(0,8),c=t.tabs.flatMap(({groups:n})=>n.flatMap(({commands:f})=>f.filter(u=>u.kind==="inactive"&&u.issue.kind==="unsupported"&&u.issue.feature==="built-in ribbon tab"))),p=`unplaced-${t.id}`;return s`<dl>
			<dt>${i("Declared publisher")}</dt><dd>${t.publisher}</dd>
			<dt>${i("Supported hosts")}</dt
			><dd>${t.hosts.map(n=>X[n]).join(", ")}</dd>
			<dt>${i("Requirements")}</dt>
			<dd
				>${[...new Set(t.requirements.map(({name:n,minVersion:f,maxVersion:u})=>`${n} ${f}${u?` - ${u}`:""}`))].join(", ")||i("None")}</dd
			>
			<dt>${i("Icons")}</dt>
			<dd
				>${a.length?a.map(n=>n.kind==="package"&&n.preview?s`<img
											src=${n.preview}
											width="32"
											height="32"
											alt=${i("Icon preview")}
										/>`:s`<span class="icon-placeholder">
											${A("addIns","tile-icon")}
											${n.kind==="remote"?new URL(n.url).hostname:i("Icon preview unavailable")}
										</span>`):i("None")}</dd
			>
			<dt>${i("Origins this add-in may load")}</dt><dd>${o||i("None")}</dd>
		</dl>
		${c.length?s` <p id=${p}
							>${i("This editor cannot add commands to built-in ribbon tabs.")}</p
						>
						<ul
							>${c.map(n=>s`
									<li
										><button type="button" disabled aria-describedby=${p}
											>${n.label}</button
										></li
									>
								`)}</ul
						>`:h}
		<p>${i("This add-in requests:")}</p>
		<ul
			>${r.map(n=>s`<li>${n}</li>`)}</ul
		>`}function J(e,i,t,r){let{manifest:o}=e,{description:a,update:c}=q(e,i,t),p=i?.digest===e.digest;return s`<section aria-labelledby="consent-title" class="consent">
		<h3 id="consent-title" tabindex="-1">${t("Review add-in permissions")}</h3>
		<p class="tile-name">${o.name} (${o.version})</p><p>${a}</p>
		${c?s`<p>${c}</p>`:h} ${B(e,t)}
		<p
			>${t(r.persistent?"Save this add-in in host preferences.":"Install for this editor session.")}</p
		>
		<p>${r.reason??t("This add-in runs only when opened.")}</p>
		${x(o,t).map(n=>s`<p>${n}</p>`)}
		${p?s`<p>${t("This add-in is already installed.")}</p>`:h}
	</section>`}function Q(e,i,t,r){let o=t(i?"Update":"Install"),a=i?.digest===e.digest;return s`<button type="button" slot="footer" ?disabled=${r.busy} @click=${r.cancel}
			>${t("Cancel")}</button
		><button
			type="button"
			slot="footer"
			class="primary"
			aria-label=${`${o} ${e.manifest.name}`}
			?disabled=${a||r.busy}
			@click=${r.confirm}
			>${o}</button
		>`}var Y="https://marketplace.microsoft.com/en-us/marketplace/apps?product=office",E="upload-unavailable";function Z(e){try{let i=new URL(e);if(i.protocol==="https:"&&!i.username&&!i.password)return i.href}catch{}}function k(e,i,t,r){return s`<li class="tile"
		>${r?s`<img class="tile-icon" src=${r} alt="" />`:A("addIns","tile-icon")}<div
			class="tile-body"
		>
			<p class="tile-name">${e}</p>
			<div class="tile-actions">${i}</div>${t}
		</div></li
	>`}function ee({session:e,pivot:i,query:t,busy:r,open:o,change:a,read:c}){let{installed:p,tabs:n,catalog:f,storefront:u,t:b,locale:S,product:V,launcher:C}=e,R=t.trim().toLocaleLowerCase(S),w=m=>m.toLocaleLowerCase(S).includes(R),v=(m,l,d,g)=>s`<button
			type="button"
			aria-label=${`${b(m)} ${l}`}
			?disabled=${r||!!g}
			aria-describedby=${g??h}
			@click=${d}
			>${b(m)}</button
		>`,K=new Set(n.map(({id:m})=>m)),$=[];switch(i){case"My Add-ins":$=n.filter(({label:l})=>w(l)).map(({id:l,label:d,open:g})=>{let y=f.find(I=>I.id===l)?.remove;return k(d,[v("Open",d,()=>o(g)),y?v("Remove",d,()=>a(y)):h])});for(let l of p.values()){let{manifest:d}=l;if(!w(d.name))continue;let{reason:g}=C.pane(l),y=`pane-unavailable-${d.id}`;$.push(k(`${d.name} (${d.version})`,[v("Open",d.name,()=>o(()=>{C.open(l,void 0,e.restoreFocus)}),g?y:void 0),v("Remove",d.name,()=>a(()=>e.remove(d.id)))],s`${g?s`<p id=${y}>${g}</p>`:h}
							${x(d,b).map(I=>s`<p>${I}</p>`)}
							<details class="tile-details"
								><summary>${b("Add-in details")}</summary>
								${B(l,b)}
							</details>`,O(d)))}break;case"Admin Managed":$=f.filter(({id:l,label:d})=>!K.has(l)&&w(d)).map(({label:l,install:d})=>k(l,v("Install",l,()=>a(d))));break;case"Store":if(u==="off")break;if(u.kind==="catalog"){$=u.entries.filter(({label:l})=>w(l)).map(l=>k(l.label,v("Install",l.label,()=>c(d=>l.read(d)),V==="visio"?E:void 0)));break}let m=Z(u.url??Y);if(m)return s`<p
						>${b("Browse add-ins for Microsoft Office. This editor runs add-ins supplied by its host.")}</p
					>
					<a href=${m} target="_blank" rel="noopener noreferrer"
						>${u.label??b("Browse Microsoft Marketplace")}</a
					>`;break}return $.length?s`<ul class="tiles"
				>${$}</ul
			>`:s`<p class="empty"
				>${b(R?"No matching add-ins.":"No add-ins are available in this editor.")}</p
			>`}var j=["My Add-ins","Admin Managed","Store"];function te(e){let{session:i}=e,{t,storefront:r,product:o}=i,a=r==="off"?j.slice(0,2):j,c=o==="visio",p=t("Local add-in installation is unavailable in Visio."),n=t("Search add-ins");return s`<div
			class="pivots"
			role="tablist"
			aria-label=${t("Office Add-ins")}
			@keydown=${f=>e.key(f,a)}
		>
			${a.map((f,u)=>s`<button
						type="button"
						role="tab"
						id=${`pivot-${u}`}
						aria-selected=${String(e.pivot===f)}
						aria-controls="list"
						tabindex=${e.pivot===f?0:-1}
						@click=${()=>e.select(f)}
						>${t(f)}</button
					>`)}
		</div>
		<div id="list" role="tabpanel" aria-labelledby=${`pivot-${a.indexOf(e.pivot)}`}>
			<div class="tools">
				<input
					type="search"
					aria-label=${n}
					placeholder=${n}
					maxlength="120"
					.value=${e.query}
					@input=${e.search}
				/>
				<button
					id="upload"
					class="link"
					type="button"
					?disabled=${c||e.busy}
					aria-describedby=${c?E:e.error?"add-in-error":h}
					@click=${e.pick}
					>${t("Upload My Add-in")}</button
				>
				<input
					hidden
					type="file"
					accept=".xml,.json,.zip"
					aria-label=${t("Choose a local add-in file")}
					?disabled=${c||e.busy}
					@change=${e.upload}
				/>
			</div>
			${e.alert}
			${c?s`<p class="empty" id=${E}>${p}</p>`:h}
			${e.marketplace}
			${ee({session:i,pivot:e.pivot,query:e.query,busy:e.busy,open:e.open,change:e.change,read:e.read})}
		</div>`}function ie(e,i,t){if(!e.resolver||e.product==="visio")return h;let{t:r}=e;return s`<form class="tools" @submit=${t}>
		<label for="marketplace-link">${r("Add from Marketplace link")}</label>
		<input id="marketplace-link" type="text" maxlength="2048" ?disabled=${i} />
		<button type="submit" ?disabled=${i}>${r("Review add-in")}</button>
	</form>`}var re=`:host {
	display: contents;
}
office-ui-dialog {
	z-index: 1201;
}
office-ui-dialog::part(box) {
	width: min(760px, calc(100vw - 32px));
	min-width: 0;
	max-width: none;
	height: min(540px, calc(100dvh - 32px));
	box-shadow: var(--office-shadow-lg);
}
office-ui-dialog::part(body) {
	flex: 1;
	min-height: 0;
	overflow-wrap: anywhere;
}
.pivots,
.tools,
.tile-actions {
	display: flex;
	gap: var(--office-space-3);
	align-items: center;
	flex-wrap: wrap;
}
.pivots {
	border-bottom: var(--office-border-width) solid var(--office-border);
	margin-bottom: var(--office-space-4);
}
button,
input[type='search'] {
	box-sizing: border-box;
	min-height: var(--office-target-size);
	border: var(--office-border-width) solid var(--office-control-border);
	border-radius: var(--office-radius);
	padding: var(--office-space-1) var(--office-space-3);
	color: var(--office-foreground);
	background: var(--office-background);
	font: inherit;
}
button {
	cursor: pointer;
}
button:disabled {
	color: var(--office-muted-foreground);
	cursor: default;
}
button:enabled:hover {
	background: var(--office-surface);
}
button:focus-visible,
input:focus-visible,
a:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
.pivots button {
	border: 0;
	border-bottom: var(--office-border-width-thick) solid transparent;
	border-radius: 0;
	text-transform: uppercase;
}
.pivots button[aria-selected='true'] {
	border-color: var(--office-accent);
	font-weight: var(--office-font-weight-bold);
}
@media (forced-colors: active) {
	.pivots button[aria-selected='true'] {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
input[type='search'] {
	flex: 1 1 14rem;
	min-width: 0;
	background: var(--office-field-background);
	color: var(--office-field-foreground);
}
a,
a:visited,
button.link:enabled {
	color: var(--office-accent-ink);
}
button.link {
	border-color: transparent;
	text-decoration: underline;
	text-underline-offset: 0.15em;
}
.tiles {
	list-style: none;
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(min(100%, 250px), 1fr));
	gap: var(--office-space-3);
	padding: 0;
	margin: var(--office-space-4) 0;
}
.tile {
	display: flex;
	align-items: flex-start;
	gap: var(--office-space-3);
	padding: var(--office-space-4);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
	background: var(--office-surface);
}
.icon-placeholder {
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
}
.tile-icon {
	object-fit: contain;
	flex: none;
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	fill: none;
	stroke: var(--office-accent-ink);
	stroke-width: var(--office-icon-stroke);
}
.tile-name,
dt {
	font-weight: var(--office-font-weight-bold);
}
.tile-name {
	margin: 0;
}
.tile-actions,
.tile-details {
	margin-top: var(--office-space-3);
}
.tile-details summary {
	cursor: pointer;
}
.tile-details[open] > :not(summary) {
	margin-inline-start: var(--office-space-4);
}
.empty,
.status {
	color: var(--office-muted-foreground);
}
.error {
	color: var(--office-danger);
}
.error:empty,
.status:empty {
	margin: 0;
}
h3 {
	font-size: var(--office-font-size-lg);
	margin: 0 0 var(--office-space-4);
}
h3:focus {
	outline: none;
}
dd {
	margin: var(--office-space-1) 0 var(--office-space-3);
}
button.primary:enabled {
	background: var(--office-accent);
	border-color: var(--office-accent);
	color: var(--office-accent-foreground);
}
button.primary:enabled:hover {
	filter: brightness(0.92);
}
[slot='footer'] {
	min-width: var(--office-dialog-button-min-width);
}
@media (forced-colors: active) {
	.pivots button[aria-selected='true'] {
		border-bottom-color: Highlight;
	}
}

/* See theme.ts. */
@media (forced-colors: active) {
	button.primary:enabled {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,ae=class extends T{static styles=D(re);#t;#o="My Add-ins";#l="";#a="";#r="";#i;#e;#s;#n=new AbortController;show(e,i){this.#t=F(e,i),this.#t.syncTabs(),e.host.addEventListener(N,()=>this.requestUpdate(),{signal:this.#n.signal});for(let r of e.scopes)r.addEventListener(_,()=>this.requestUpdate(),{signal:this.#n.signal});this.#o=e.mode==="getAddIns"&&this.#t.storefront!=="off"?"Store":"My Add-ins",this.requestUpdate(),this.shell?.show(),this.renderRoot.querySelector('input[type="search"]')?.focus();let t=z(e.host);this.#t.restore&&this.restore(this.#t,t?()=>t:this.#t.restore)}async restore(e,i){let t=this.#e=new AbortController;this.requestUpdate();try{await i(t.signal),t.signal.aborted||e.syncTabs()}catch{this.#r=e.t("Could not load saved add-ins.")}finally{this.#e=void 0,t.signal.aborted||this.requestUpdate()}}get shell(){return this.renderRoot.querySelector("office-ui-dialog")}disconnectedCallback(){super.disconnectedCallback(),this.#e?.abort(),this.#n.abort()}close(){this.remove(),this.#s?this.#s():this.#t?.restoreFocus()}pivot(e){this.#o=e,this.#a="",this.#r="",this.requestUpdate()}pivotKey(e,i){let t=i.indexOf(this.#o),r=e.key==="Home"?i[0]:e.key==="End"?i.at(-1):e.key==="ArrowRight"?i[(t+1)%i.length]:e.key==="ArrowLeft"?i[(t+i.length-1)%i.length]:void 0;r&&(e.preventDefault(),this.pivot(r),this.renderRoot.querySelector('[aria-selected="true"]')?.focus())}upload=e=>{let i=e.currentTarget;if(!(i instanceof HTMLInputElement))return;let t=i.files?.[0];i.value="",t&&this.read(()=>t)};resolve=e=>{e.preventDefault();let i=this.#t;if(!i?.resolver||this.#e)return;let t=this.renderRoot.querySelector("#marketplace-link"),r=G(t?.value??"");if(!r){this.showError(i.t("Enter a Microsoft Marketplace link or asset ID.")),t?.focus();return}let o=i.resolver;this.read(a=>o(r,a),"#marketplace-link")};async read(e,i="#upload"){let t=this.#t;if(!t||t.product==="visio"||this.#e)return;let r=this.#e=new AbortController;this.#r="",this.#a=t.t("Loading add-ins\u2026"),this.requestUpdate();let o;try{if(o=await import("./VPBP3QJD.js"),r.signal.aborted||!this.shell?.open)return;let a=await e(r.signal);if(r.signal.aborted||!this.shell?.open)return;let{addIn:c,bytes:p}=await o.readAddInInput(a,{...t.manifestOptions(),host:t.product});if(r.signal.aborted||!this.shell?.open)return;this.#i={addIn:c,bytes:p,previous:t.installed.get(c.manifest.id)},this.#a="",this.#r=""}catch(a){this.#a="",this.showError(t.t(o?.addInError(a)??"Could not update the add-in."))}finally{if(this.#e=void 0,this.shell?.open){this.requestUpdate();let a=this.#i?"#consent-title":i;this.renderRoot.querySelector(a)?.focus()}}}confirm(){let e=this.#i,i=this.#t;!e||!i||this.change(async()=>{await i.install(e),this.#s=()=>{W(i.host,e.addIn,i.t)||i.restoreFocus()}})}cancel(){this.#i=void 0,this.#a="",this.#r="",this.requestUpdate(),this.renderRoot.querySelector('input[type="search"]')?.focus()}async change(e){if(!this.#e){this.#e=new AbortController,this.#a="",this.#r="",this.requestUpdate();try{await e(),this.shell?.close()}catch{this.showError(this.#t?.t("Could not update the add-in.")??"")}finally{this.#e=void 0,this.shell?.open&&this.requestUpdate()}}}showError(e){this.#r=e,this.requestUpdate(),this.updateComplete.then(()=>this.renderRoot.querySelector('[role="alert"]')?.scrollIntoView?.({block:"nearest"}))}renderError(){return s`<p id="add-in-error" class="error" role="alert">${this.#r}</p>`}render(){let e=this.#t;if(!e)return h;let{t:i}=e;return s`<office-ui-dialog
			.heading=${i("Office Add-ins")}
			.closeLabel=${i("Close dialog")}
			@office-dialog-closed=${t=>{t.target===t.currentTarget&&this.close()}}
		>
			${this.#i?s`${this.renderError()}${J(this.#i.addIn,this.#i.previous,i,{persistent:!!e.restore,reason:e.launcher.pane(this.#i.addIn).reason})}`:te({session:e,pivot:this.#o,query:this.#l,busy:!!this.#e,error:this.#r,alert:this.renderError(),marketplace:this.#o==="My Add-ins"?ie(e,!!this.#e,this.resolve):h,select:t=>this.pivot(t),key:(t,r)=>this.pivotKey(t,r),search:t=>{t.currentTarget instanceof HTMLInputElement&&(this.#l=t.currentTarget.value,this.requestUpdate())},pick:()=>this.renderRoot.querySelector('input[type="file"]')?.click(),upload:this.upload,open:t=>{this.#s=t,this.shell?.close()},change:t=>{this.change(t)},read:t=>{this.read(t)}})}
			<p class="status" role="status">${this.#a}</p>
			${this.#i?Q(this.#i.addIn,this.#i.previous,i,{cancel:()=>this.cancel(),confirm:()=>this.confirm(),busy:!!this.#e}):s`<button type="button" slot="footer" @click=${()=>this.shell?.close()}
							>${i("Close")}</button
						>`}
		</office-ui-dialog>`}},oe=M("office-ui-add-ins-dialog",()=>ae,[L]);function me(e,i,t){let{host:r}=e,o=r.ownerDocument.defaultView?.customElements;oe(o);let a=r.ownerDocument.createElement("office-ui-add-ins-dialog");if(!(!("show"in a)||typeof a.show!="function"))return t.append(a),a.show(e,i),a}export{ae as OfficeUiAddInsDialog,oe as defineAddInsDialog,me as mountAddInsDialog};
