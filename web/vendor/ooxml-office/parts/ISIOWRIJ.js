import{a as f}from"./RBOX3JSQ.js";import"./BHAINUWK.js";import"./5YAPW66M.js";import"./ZR44OTUP.js";import"./MSTVW7DE.js";import"./LPJIIYT3.js";import"./NKAFEPPL.js";import"./KV4A6MF2.js";import"./SI62SLSB.js";import"./FP2QPGEV.js";import"./S42BV5D4.js";import"./L4NCPO5M.js";import"./E5RQQY7P.js";import"./3L35JCJT.js";import"./FEBOIFYL.js";import"./Y7JG5TWK.js";import"./TXVN37VY.js";import{a as l}from"./WAYEBWCM.js";import"./7EF7TCKR.js";import"./XQ324I4E.js";import"./CI53Y46J.js";import{h as c,l as s}from"./LQT7J3TJ.js";import{g as a}from"./2BM6P2OY.js";import"./5TS5OXTT.js";import"./RU4CZU7U.js";import"./B6LLMZPT.js";import"./4GV2AGQD.js";import"./W6QK4MU5.js";import"./ENMIENNU.js";import"./JEHN3IFY.js";import"./7HGMCL2U.js";import"./RVD4IDIC.js";import{b as t,f as r}from"./5C7XULRA.js";import"./VLHGUYIN.js";import"./M5ASCKRP.js";import"./3WQRGNBA.js";import"./KRM4QATO.js";import"./3SNILYA3.js";import"./4UYP6LSP.js";import"./CD6FD27Z.js";import"./DFGVOFOQ.js";import"./GTXINLME.js";var p=`:host {
	display: contents;
}
office-ui-dialog::part(box) {
	width: min(28rem, calc(100vw - var(--office-space-6)));
}
p {
	margin: 0 0 var(--office-space-3);
	line-height: 1.45;
}
.entries {
	display: grid;
	gap: var(--office-space-1);
	max-height: 45vh;
	overflow: auto;
	padding: var(--office-space-1);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
}
label {
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
	padding: var(--office-space-2);
	cursor: pointer;
	border-radius: var(--office-radius-sm);
}
bdi {
	overflow-wrap: anywhere;
}
label:hover {
	background: var(--office-selected);
}
input {
	margin: 0;
	accent-color: var(--office-accent);
}
.actions {
	display: flex;
	flex-wrap: wrap;
	gap: var(--office-space-2);
	justify-content: flex-end;
}
button {
	min-height: var(--office-control-height-lg);
	min-width: var(--office-dialog-button-min-width);
	padding: var(--office-space-1) var(--office-space-3);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
	background: var(--office-surface);
	color: var(--office-foreground);
	font: inherit;
	cursor: pointer;
}
button.primary {
	background: var(--office-accent);
	color: var(--office-accent-foreground);
	border-color: var(--office-accent);
}
button:disabled {
	opacity: 0.6;
	cursor: default;
}
:is(input, button):focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
[role='alert'] {
	margin-top: var(--office-space-2);
	color: var(--office-danger);
}

/* See theme.ts. */
@media (forced-colors: active) {
	button.primary {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,d=class extends s{static styles=c(p);static properties={entries:{attribute:!1},selection:{attribute:!1},locale:{type:String},busy:{type:Boolean},forCopy:{attribute:!1},unavailable:{type:Boolean}};choose;cancel;constructor(){super(),this.entries=[],this.selection=new Set,this.locale="",this.busy=!1,this.forCopy=!1,this.unavailable=!1}connectedCallback(){l(this.ownerDocument.defaultView?.customElements),super.connectedCallback()}#e(e){if(this.busy)return;let i=new Set(this.selection);i.delete(e)||i.add(e),this.selection=i,this.unavailable=!1}render(){let e=f(this.locale),i=this.forCopy?e.basicCopyTitle:e.basicTitle,n=this.forCopy?this.selection.size?e.basicCopySelected:e.basicCopyNone:e.basicNext;return t`<office-ui-dialog
			open
			.heading=${i}
			.closeLabel=${e.close}
			@office-dialog-close=${()=>this.cancel?.()}
		>
			<p>${this.forCopy?e.basicCopyIntro:e.basicIntro}</p>
			<div class="entries" role="group" aria-label=${i}>
				${this.entries.map(o=>t`<label>
							<input
								type="checkbox"
								.checked=${this.selection.has(o)}
								?disabled=${this.busy}
								@change=${()=>this.#e(o)}
							/>
							<bdi>${o.library}.${o.name}</bdi>
						</label>`)}
			</div>
			${this.unavailable?t`<p role="alert">${e.basicUnavailable}</p>`:r}
			<div slot="footer" class="actions">
				<button type="button" @click=${()=>this.cancel?.()}>${e.cancel}</button>
				<button
					type="button"
					class="primary"
					?disabled=${!this.forCopy&&!this.selection.size||this.busy}
					@click=${()=>this.choose?.(this.entries.filter(o=>this.selection.has(o)))}
					>${n}</button
				>
			</div>
		</office-ui-dialog>`}},g=a("office-ui-vba-basic-picker",()=>d);export{d as OfficeUiVbaBasicPicker,g as defineVbaBasicPicker};
