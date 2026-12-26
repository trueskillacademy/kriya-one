import{a as je,c as We,d as Ve,e as Ge}from"./DAHXTKHC.js";import{a as Fe,b as Ye,c as Xe,e as Je}from"./5NIEIW5N.js";import{a as A,b as J}from"./MUKL3WUU.js";import{b as X}from"./5UGP6TND.js";import{a as Ne,b as Be,c as he,d as Ke}from"./BRCJI6ZE.js";import{a as ue}from"./B7MZ43VG.js";import{a as Ae,d as Ce}from"./O3Y6374J.js";import{c as j,e as D,g as k,h as W,i as h,j as Ue,k as $,l as x,m as He,o as S}from"./Y7QWONCA.js";import{a as Qe,b as Ze}from"./B6LLMZPT.js";import{a as pe}from"./4GV2AGQD.js";import{a as I,b as F}from"./W6QK4MU5.js";import{G as Oe,H as Pe,I as Me,J as Re,K as qe,a as De,z as fe}from"./5PGFNYCC.js";import{a as g}from"./ENMIENNU.js";import{a as M}from"./JEHN3IFY.js";import{c as le,d as G,e as Y,f as ce,o as de,q as N,r as Le}from"./7HGMCL2U.js";import{b as s,f as b,h as _e,i as _}from"./5C7XULRA.js";import{Ya as Ie}from"./4LBHXTQ5.js";import{d as ze,j as ae,k as se}from"./VLHGUYIN.js";import{A as Ee,L as Te,M as ne}from"./KRM4QATO.js";var Tt={heading:"Comments",list:"Comments",close:"Close comments",newComment:"New comment",add:"Add comment",reply:"Reply",resolve:"Resolve",reopen:"Reopen",resolved:"Resolved",edit:"Edit",save:"Save",cancel:"Cancel",delete:"Delete",edited:"Edited",empty:"No comments"};function Lt(e){let t=e.trim().split(/\s+/).filter(Boolean);return(t.length>1?[t[0],t.at(-1)]:t).map(i=>[...i][0]??"").join("").toLocaleUpperCase()}function Dt(e,t){if(!e)return"";if(!/^\d{4}-\d{2}-\d{2}/.test(e))return e;let i=new Date(e);if(Number.isNaN(i.getTime()))return e;try{return new Intl.DateTimeFormat(t,{dateStyle:"medium",timeStyle:"short"}).format(i)}catch{return e}}var Ot=`:host {
	--_card: var(--_office-look-cards) var(--office-background);
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	gap: var(--office-space-2);
	width: var(--office-comments-pane-width);
	padding: var(--office-space-2-5) var(--office-space-3);
	overflow-y: auto;
	border: var(--_office-look-card-edge, 0);
	border-inline-start: var(
		--_office-look-card-edge,
		var(--office-border-width) solid var(--office-border)
	);
	border-radius: var(--_office-look-surface-radius, 0);
	box-shadow: var(--_office-look-card-shadow, none);
	background: var(--_card, var(--office-surface));
	color: var(--office-foreground);
	font: var(--office-font-size-sm) / var(--office-line-height) var(--office-font);
}
:host([hidden]) {
	display: none;
}
:host([list-only]) {
	width: auto;
	padding: 0;
	border: 0;
	border-radius: 0;
	box-shadow: none;
	background: transparent;
}
.header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--office-space-2);
}
h2 {
	margin: 0;
	font-size: var(--office-font-size);
	font-weight: var(--office-font-weight-bold);
}
.composer,
.reply,
.edit {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--office-space-1);
}
textarea {
	box-sizing: border-box;
	width: 100%;
	min-height: var(--office-control-height-lg);
	resize: vertical;
	padding: var(--office-space-1) var(--office-space-1-5);
	font: inherit;
	color: inherit;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-background);
}
button {
	min-height: var(--office-input-height);
	padding: var(--office-space-0) var(--office-space-2);
	font: inherit;
	color: inherit;
	cursor: pointer;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-background);
}
button:disabled,
textarea:disabled {
	opacity: 0.5;
	cursor: default;
}
.threads {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-2);
}
.thread {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1-5);
	padding: var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
	cursor: pointer;
}
.thread[aria-current='true'] {
	border-color: var(--office-accent);
	box-shadow: inset var(--office-border-width-thick) 0 0 var(--office-accent);
}
.thread[data-resolved='true'] {
	opacity: 0.65;
}
.anchor {
	display: flex;
	align-items: center;
	gap: var(--office-space-1-5);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}
.anchor-label {
	font-weight: var(--office-font-weight-medium);
}
.badge {
	padding: 0 var(--office-space-1);
	border-radius: var(--office-radius-full);
	background: var(--office-selected);
}
.comment {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
	cursor: auto;
}
.comment.reply {
	margin-inline-start: var(--office-space-3);
	padding-inline-start: var(--office-space-2);
	border-inline-start: var(--office-border-width) solid var(--office-border);
}
.meta {
	display: flex;
	align-items: center;
	gap: var(--office-space-1-5);
	min-width: 0;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}
.avatar {
	display: inline-grid;
	flex: none;
	place-items: center;
	width: var(--office-comment-avatar-size);
	height: var(--office-comment-avatar-size);
	border-radius: 50%;
	background: var(--office-accent);
	color: var(--office-accent-foreground);
	font-size: var(--office-font-size-2xs);
	font-weight: var(--office-font-weight-bold);
}
.author {
	overflow: hidden;
	color: var(--office-foreground);
	font-weight: var(--office-font-weight-medium);
	text-overflow: ellipsis;
	white-space: nowrap;
}
time {
	margin-inline-start: auto;
	white-space: nowrap;
}
.text {
	margin: 0;
	white-space: pre-wrap;
	overflow-wrap: anywhere;
}
.content {
	overflow-x: auto;
}
.content img {
	max-width: 100%;
	height: auto;
}
.content table {
	border-collapse: collapse;
}
.content td {
	padding: var(--office-space-1);
	border: var(--office-border-width) solid var(--office-border);
	vertical-align: top;
}
.object {
	padding: 0 var(--office-space-1);
	border: var(--office-border-width) dashed var(--office-border);
	color: var(--office-muted-foreground);
}
u.underline-double {
	text-decoration-style: double;
}
u.underline-dotted {
	text-decoration-style: dotted;
}
u.underline-dashed {
	text-decoration-style: dashed;
}
u.underline-wavy {
	text-decoration-style: wavy;
}
.mention {
	color: var(--office-accent, #0f6cbd);
	font-weight: var(--office-font-weight-medium);
}
mark.match {
	background: var(--office-accent);
	color: var(--office-accent-foreground);
}
.format {
	display: flex;
	gap: var(--office-space-1);
}
.format button {
	min-width: var(--office-input-height);
}
.format button[aria-pressed='true'] {
	background: var(--office-selected);
	border-color: var(--office-accent);
}
.link {
	display: flex;
	flex-wrap: wrap;
	gap: var(--office-space-1);
	width: 100%;
}
.link input {
	box-sizing: border-box;
	flex: 1 1 100%;
	min-width: 0;
	min-height: var(--office-input-height);
	padding: var(--office-space-0) var(--office-space-1-5);
	font: inherit;
	color: inherit;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-background);
}
.preview {
	box-sizing: border-box;
	width: 100%;
	padding: var(--office-space-1) var(--office-space-1-5);
	border-inline-start: var(--office-border-width-thick) solid var(--office-border);
}
.text a {
	color: var(--office-accent);
}
.actions {
	display: flex;
	flex-wrap: wrap;
	gap: var(--office-space-1);
}
.empty {
	margin: 0;
	color: var(--office-muted-foreground);
}
.thread:focus-visible,
textarea:focus-visible,
input:focus-visible,
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
@media (forced-colors: active) {
	.thread[aria-current='true'] {
		border-color: Highlight;
	}
	.format button[aria-pressed='true'] {
		outline: var(--office-border-width-thick) solid Highlight;
	}
	mark.match {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
}

/* See theme.ts. */
@media (forced-colors: active) {
	.avatar {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,Pt=(e,t)=>(t??[]).filter(i=>Number.isFinite(i.start)&&Number.isFinite(i.length)&&i.length>0&&i.start>=0&&i.start+i.length<=e.length).sort((i,o)=>i.start-o.start);function Mt(e,t){let i=String(e??""),o=[],r=0;for(let a of Pt(i,t))a.start<r||(a.start>r&&o.push({kind:"text",text:i.slice(r,a.start)}),o.push({kind:"mention",text:i.slice(a.start,a.start+a.length),...a.id!==void 0?{id:a.id}:{},...a.name!==void 0?{name:a.name}:{}}),r=a.start+a.length);return r<i.length&&o.push({kind:"text",text:i.slice(r)}),o}function Rt(e){return e(`
`),b}var qt=(e="")=>/^[\w\s#%.,()/+-]+$/u.test(e)?`background-color:${e}`:b,be="new",R="edit",Q=e=>`reply:${e}`,It=new Set(["BUTTON","TEXTAREA","INPUT","A","SELECT"]),_t=class extends S{static styles=$(Ot);static properties={threads:{attribute:!1},activeThreadId:{attribute:"active-thread-id",type:String},highlight:{attribute:!1},readOnly:{attribute:"read-only",...x},listOnly:{attribute:"list-only",...x},closable:x,addDisabled:{attribute:"add-disabled",...x},currentAuthor:{attribute:"current-author",type:String},canResolve:{attribute:!1},canDelete:{attribute:!1},checkEdit:{attribute:!1},checkLink:{attribute:!1},labels:{attribute:!1},classNames:{attribute:!1},locale:{type:String}};focusedId;editing;drafts=new Map;formatTools;editProblem;constructor(){super(),this.threads=[],this.activeThreadId=null,this.highlight=null,this.readOnly=!1,this.listOnly=!1,this.closable=!1,this.addDisabled=!1,this.currentAuthor=null,this.canResolve=null,this.canDelete=null,this.checkEdit=null,this.checkLink=null,this.labels={},this.classNames={},this.locale=null}get text(){return{...Tt,...this.labels}}get locked(){return h(this.readOnly)}get rovingId(){let e=this.threads.map(t=>t.id);return this.focusedId&&e.includes(this.focusedId)?this.focusedId:this.activeThreadId&&e.includes(this.activeThreadId)?this.activeThreadId:e[0]}card(e){return e===void 0?null:[...this.renderRoot.querySelectorAll(".thread")].find(t=>t.dataset.threadId===e)??null}focus(e){let t=this.card(this.rovingId)??this.renderRoot.querySelector("textarea");t?t.focus(e):super.focus(e)}revealHighlight(){this.renderRoot.querySelector("mark.match")?.scrollIntoView?.({block:"nearest"})}focusComposer(){this.renderRoot.querySelector("textarea.new")?.focus()}submitNew(){if(h(this.addDisabled))return;let e=this.takeDraft(be);e&&this.fire("comment-add",e)}submitReply(e){let t=this.takeDraft(Q(e));t&&this.fire("comment-reply",{threadId:e,...t})}box(e){let t=e.startsWith(Q(""))?e.slice(Q("").length):void 0;return t!==void 0?this.card(t)?.querySelector("textarea.reply-box")??null:this.renderRoot.querySelector(e===be?"textarea.new":"textarea.edit-box")}get editBox(){return this.box(R)}takeDraft(e){let t=this.box(e),i=t?.value.trim();if(!t||!i||this.locked)return;let o=this.drafts.get(e)?.trimmed;return t.value="",this.drafts.delete(e),this.shadowRoot?.activeElement===t&&this.openDraft(e),this.requestUpdate(),{text:i,...o&&{runs:o}}}async openDraft(e){if(!this.text.formats||this.locked||this.drafts.has(e))return;try{this.formatTools??=await import("./BUSE7F7Y.js")}catch{return}let t=this.box(e);if(!t||this.drafts.has(e))return;for(let o of this.drafts.keys())o!==R&&!this.box(o)?.value&&this.drafts.delete(o);let i=new this.formatTools.CommentFormatEdit("");i.catchUp(t.value),this.drafts.set(e,i),this.requestUpdate()}startEdit(e){let{id:t,author:i,text:o,displayRuns:r}=e,a={id:t,author:i,text:o,...r&&{displayRuns:r}};this.editing=a,this.editProblem=void 0,this.drafts.delete(R),this.text.formats&&!e.mentions?.length&&import("./BUSE7F7Y.js").then(n=>{if(this.editing!==a)return;this.formatTools=n;let c=new n.CommentFormatEdit(o,r);this.drafts.set(R,c);let f=this.editBox;f&&c.catchUp(f.value),this.requestUpdate()},()=>{}),this.requestUpdate(),this.editBox?.focus()}stopEdit(){this.editing=void 0,this.drafts.delete(R),this.editProblem=void 0,this.requestUpdate()}editConflict(e){return!!this.text.editConflict&&this.editing?.id===e.id&&(this.editing.text!==e.text||!!this.text.formats&&JSON.stringify(this.editing.displayRuns)!==JSON.stringify(e.displayRuns)||this.editing.author!==e.author||e.author!==this.currentAuthor||!!e.textReadOnly)}saveEdit(e,t){if(this.editConflict(t)||t.textReadOnly||t.author!==this.currentAuthor)return;let i=this.editBox?.value;if(!i?.trim())return;let o=this.drafts.get(R),r=o?.changed?o.runs:void 0;if(this.editProblem=i===t.text?void 0:this.checkEdit?.(t,i),this.editProblem)return this.requestUpdate();this.stopEdit(),!(i===t.text&&!r||this.locked)&&this.fire("comment-edit",{threadId:e.id,commentId:t.id,text:i,...r&&{runs:r}})}onBoxKey(e,t){e.key==="Enter"&&(e.ctrlKey||e.metaKey)&&!e.isComposing&&(e.preventDefault(),t())}travel(e,t){let i=this.box(e),o=this.drafts.get(e)?.travel(t);!i||!o||(i.value!==o.text&&(i.value=o.text),i.setSelectionRange(o.from,o.to),this.requestUpdate())}onFormatKey(e,t){let i=this.drafts.get(t),o=this.box(t);if(!i||!o||!this.formatTools)return!1;let r=this.formatTools.formatOfKey(e),a=this.formatTools.undoOfKey(e);return!r&&a===void 0?!1:(e.preventDefault(),e.stopPropagation(),r?i.toggle(r,o.selectionStart,o.selectionEnd):this.travel(t,a),this.requestUpdate(),!0)}onEditKey(e,t,i){if(!this.onFormatKey(e,R)){if(e.key!=="Escape")return this.onBoxKey(e,()=>this.saveEdit(t,i));e.preventDefault(),e.stopPropagation(),this.stopEdit()}}select(e){this.focusedId=e,this.requestUpdate(),this.fire("thread-select",{threadId:e})}onThreadClick(e,t){e.composedPath().some(i=>i instanceof HTMLElement&&It.has(i.tagName))||this.select(t)}onListKey(e){let t=e.composedPath()[0];if(!(t instanceof HTMLElement)||!t.classList.contains("thread"))return;let i=this.threads.map(a=>a.id),o=i.indexOf(t.dataset.threadId??"");if(o<0)return;let r={ArrowDown:Math.min(o+1,i.length-1),ArrowUp:Math.max(o-1,0),Home:0,End:i.length-1}[e.key];r!==void 0?(e.preventDefault(),this.focusedId=i[r],this.requestUpdate(),this.card(this.focusedId)?.focus()):(e.key==="Enter"||e.key===" ")&&(e.preventDefault(),this.select(i[o]))}renderActions(e,t,i){if(h(this.listOnly))return b;let o=this.text,r=this.locked,a=!!this.currentAuthor&&t.author===this.currentAuthor&&!t.textReadOnly,n=e.id,c=e.resolved?"reopen":"resolve",f=i&&(this.canResolve?.(e)??!0),l=this.canDelete?.(e,t)??!0;return s`<div class="actions"
			>${f?s`<button type="button" data-action=${c} ?disabled=${r} @click=${()=>e.resolved?this.fire("thread-reopen",{threadId:n}):this.fire("thread-resolve",{threadId:n})}>${e.resolved?o.reopen:o.resolve}</button>`:b}${a&&this.editing?.id!==t.id?s`<button type="button" data-action="edit" ?disabled=${r} @click=${()=>this.startEdit(t)}>${o.edit}</button>`:b}${l?s`<button
							type="button"
							data-action="delete"
							?disabled=${r}
							@click=${()=>this.fire("comment-delete",{threadId:n,commentId:t.id})}
							>${o.delete}</button
						>`:b}</div
		>`}renderRun(e,t){let i=t(e.text);return e.bold&&(i=s`<strong>${i}</strong>`),e.italic&&(i=s`<em>${i}</em>`),e.underline&&(i=s`<u class=${g(e.underlineStyle&&`underline-${e.underlineStyle}`)}
				>${i}</u
			>`),e.strike&&(i=s`<s>${i}</s>`),e.verticalAlign==="subscript"&&(i=s`<sub>${i}</sub>`),e.verticalAlign==="superscript"&&(i=s`<sup>${i}</sup>`),e.link&&(i=s`<a href=${e.link} target="_blank" rel="noopener noreferrer">${i}</a>`),i}renderBlocks(e,t){return e.map(i=>i.kind==="table"?s`<table
						><tbody
							>${i.rows.map(o=>s`<tr>${o.map(r=>s`<td>${this.renderBlocks(r,t)}</td>`)}</tr>`)}</tbody
						></table
					>`:s`<p class="text"
						>${i.items.map(o=>{if(!("picture"in o))return this.renderRun(o,t);let{url:r,alt:a,widthPx:n,heightPx:c}=o.picture;return r?s`<img src=${r} alt=${a} width=${n} height=${c} />`:s`<span class="object" role="img" aria-label=${a}>${a}</span>`})}${Rt(t)}</p
					>`)}marked(e,t,i){let o=this.highlight;if(o?.commentId!==e.id)return t;let r=Math.max(o.start-i,0),a=Math.min(o.start+o.length-i,t.length);return r>=a?t:[t.slice(0,r),s`<mark class="match">${t.slice(r,a)}</mark>`,t.slice(a)]}marker(e){let t=0;return i=>{let o=this.marked(e,i,t);return t+=i.length,o}}commentBody(e){let t=this.marker(e);return!e.mentions?.length&&e.displayRuns?.map(i=>i.text).join("")===e.text?e.displayRuns.map(i=>this.renderRun(i,t)):e.mentions?.length?Mt(e.text,e.mentions).map(i=>i.kind==="mention"?s`<span class="mention" data-mention="">${t(i.text)}</span>`:t(i.text)):t(e.text)}controlsOf(e){let{formats:t}=this.text,i=this.drafts.get(e);if(!(!i||!t||this.locked))return this.formatTools?.formatControls(i,t,()=>this.box(e),()=>this.requestUpdate(),({link:o,...r})=>this.renderRun(o?{...r,underline:!0}:r,a=>a),this.checkLink??void 0)}onDraftInput(e,t){let i=e.target;this.drafts.get(t)?.retype(i.value,i.selectionEnd,e.isComposing),this.onDraftMove(t)}onDraftUndo(e,t){let i=e.inputType==="historyUndo";!this.drafts.has(t)||!i&&e.inputType!=="historyRedo"||(e.preventDefault(),this.travel(t,i))}onDraftMove(e){this.drafts.has(e)&&this.requestUpdate()}renderDraftBox(e,t,i,o){let r=this.controlsOf(e),a=()=>this.onDraftMove(e);return s`${r?.toolbar??b}<textarea
				class=${t}
				aria-label=${i}
				placeholder=${i}
				?disabled=${this.locked}
				@focus=${()=>this.openDraft(e)}
				@input=${n=>this.onDraftInput(n,e)}
				@beforeinput=${n=>this.onDraftUndo(n,e)}
				@compositionend=${()=>this.drafts.get(e)?.settle()}
				@select=${a}
				@keyup=${a}
				@click=${a}
				@keydown=${n=>this.onFormatKey(n,e)||this.onBoxKey(n,o)}
			></textarea
			>${r?.preview??b}`}renderComment(e,t,i){let o=this.text,r=Dt(t.created,this.locale??void 0),a=this.editing?.id===t.id?this.controlsOf(R):void 0,n=()=>this.onDraftMove(R),c=this.editing?.id===t.id&&!this.locked?s`<div class="edit"
						>${a?.toolbar??b}<textarea
							class="edit-box"
							aria-label=${o.edit}
							.value=${o.editConflict?this.editing.text:t.text}
							@input=${f=>this.onDraftInput(f,R)}
							@beforeinput=${f=>this.onDraftUndo(f,R)}
							@compositionend=${()=>this.drafts.get(R)?.settle()}
							@select=${n}
							@keyup=${n}
							@click=${n}
							@keydown=${f=>this.onEditKey(f,e,t)}
						></textarea
						>${a?.preview??b}${this.editConflict(t)?s`<div role="alert">${o.editConflict}</div>`:this.editProblem?s`<div role="alert">${this.editProblem}</div>`:b}<div
							class="actions"
							><button
								type="button"
								data-action="save"
								?disabled=${this.editConflict(t)}
								@click=${()=>this.saveEdit(e,t)}
								>${o.save}</button
							><button type="button" data-action="cancel" @click=${()=>this.stopEdit()}
								>${o.cancel}</button
							></div
						></div
					>`:t.content?s`<div class="content"
							>${this.renderBlocks(t.content,this.marker(t))}</div
						>`:s`<p class="text">${this.commentBody(t)}</p>`;return s`<div
			class="comment ${i?"root":"reply"} ${this.classNames.comment??""}"
			data-comment-id=${t.id}
			data-resolved=${String(e.resolved)}
			><div class="meta"
				><span class="avatar" aria-hidden="true" style=${qt(t.color)}
					>${t.initials||Lt(t.author)}</span
				><span class="author">${t.author}</span
				>${r?s`<time datetime=${g(t.created)}>${r}</time>`:b}${t.edited?s`<span class="edited">${o.edited}</span>`:b}</div
			>${c}${this.renderActions(e,t,i)}</div
		>`}renderThread(e,t){let i=this.text,[o,...r]=e.comments,a=e.resolved&&i.resolved,n=e.anchorLabel||a?s`<div class="anchor"
						>${e.anchorLabel?s`<span class="anchor-label">${e.anchorLabel}</span>`:b}${a?s`<span class="badge">${i.resolved}</span>`:b}</div
					>`:b,c=h(this.listOnly)?b:s`<div class="reply">
					${this.renderDraftBox(Q(e.id),"reply-box",i.reply,()=>this.submitReply(e.id))}<button
						type="button"
						data-action="reply"
						?disabled=${this.locked}
						@click=${()=>this.submitReply(e.id)}
						>${i.reply}</button
					></div
				>`;return s`<article
			role="listitem"
			class="thread ${this.classNames.thread??""}"
			data-thread-id=${e.id}
			data-resolved=${String(e.resolved)}
			aria-current=${g(e.id===this.activeThreadId?"true":void 0)}
			tabindex=${e.id===t?"0":"-1"}
			@click=${f=>this.onThreadClick(f,e.id)}
			>${n}${o?this.renderComment(e,o,!0):b}${r.map(f=>this.renderComment(e,f,!1))}${c}</article
		>`}render(){let e=this.text,t=h(this.closable),i=e.heading||t?s`<div class="header"
						>${e.heading?s`<h2>${e.heading}</h2>`:b}${t?s`<button type="button" class="close" data-action="close" aria-label=${e.close} @click=${()=>this.fire("comments-close",{})}>${e.close}</button>`:b}</div
					>`:b,o=h(this.listOnly)?b:s`<div class="composer">
					${this.renderDraftBox(be,"new",e.newComment,()=>this.submitNew())}<button
						type="button"
						data-action="add"
						?disabled=${this.locked||h(this.addDisabled)}
						@click=${()=>this.submitNew()}
						>${e.add}</button
					></div
				>`,r=this.rovingId,a=this.threads.length?s`<div class="threads" role="list" aria-label=${e.list} @keydown=${this.onListKey}
					>${M(this.threads,n=>n.id,n=>this.renderThread(n,r))}</div
				>`:s`<p class="empty">${e.empty}</p>`;return s`${i}${o}${a}`}},Vr=k("office-ui-comments-pane",()=>_t);var Ut=new Set(["script","foreignobject","iframe","object","embed"]),et=({name:e,value:t})=>/^on/i.test(e)||/^(?:(?:java|vb)script:|data:(?!image\/))/i.test(t.replace(/[\0- \x7f-\x9f\u200b-\u200d\ufeff]/g,""));function ve(e,t){let i=e.defaultView?.DOMParser??globalThis.DOMParser;if(typeof i!="function")return null;let o=new i().parseFromString(t,"image/svg+xml"),r=o.documentElement;if(r.localName!=="svg"||o.getElementsByTagName("parsererror").length>0)return null;for(let a of Array.from(r.querySelectorAll("*"))){if(Ut.has(a.localName.toLowerCase())){a.remove();continue}for(let n of Array.from(a.attributes))et(n)&&a.removeAttribute(n.name)}for(let a of Array.from(r.attributes))et(a)&&r.removeAttribute(a.name);return e.importNode(r,!0)}var Ht=`:host {
	display: inline-flex;
	position: relative;
	flex: none;
}
`,Ft=`[data-office-gallery] {
	display: inline-flex;
	position: relative;
	flex: none;
	color: var(--office-foreground);
}
[data-office-gallery] .gallery-view {
	display: contents;
}
[data-office-gallery] button {
	box-sizing: border-box;
	font: inherit;
	color: inherit;
	cursor: pointer;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
}
[data-office-gallery] button:hover:not(:disabled) {
	background: var(--office-selected);
}
[data-office-gallery] button:disabled {
	opacity: 0.4;
	cursor: not-allowed;
}
[data-office-gallery] button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
[data-office-gallery] .trigger {
	display: inline-flex;
	align-items: center;
	gap: var(--office-space-1-5);
	min-height: var(--office-gallery-trigger-height);
	padding: 0 var(--office-space-1-5);
	font-size: var(--office-font-size-sm);
	white-space: nowrap;
}
[data-office-gallery]:not([mode='inline']) .trigger {
	border-color: transparent;
	background: transparent;
}
[data-office-gallery] .trigger svg {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
[data-office-gallery][mode='inline'] .trigger,
[data-office-gallery][chevron-only] .trigger {
	align-self: stretch;
	padding: 0 var(--office-space-1);
}
[data-office-gallery] .strip {
	display: flex;
	gap: var(--office-space-0);
	padding: var(--office-space-0);
	align-items: center;
}
[data-office-gallery] .tile {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex: none;
	padding: var(--office-space-0);
}
[data-office-gallery] .tile[aria-pressed='true'] {
	border: var(--office-border-width-thick) solid var(--office-accent);
	background: color-mix(in srgb, var(--office-accent) 15%, var(--office-background));
}
[data-office-gallery] .tile svg {
	max-width: 100%;
	max-height: 100%;
}
[data-office-gallery][mode='inline'] .strip {
	/* A ribbon that runs out of room shows fewer tiles before it folds a group (the rest stay
	   behind More), as Office does; unset, the strip keeps every tile. */
	max-width: var(--office-ribbon-strip-max, none);
	overflow-x: var(--office-ribbon-strip-overflow, visible);
	gap: 0;
	border: var(--office-border-width) solid var(--office-border);
	border-inline-end: 0;
	border-radius: var(--office-radius-sm) 0 0 var(--office-radius-sm);
	background: var(--office-gallery-strip-background);
}
/* A tile the capped strip clips (gallery-strip-fit.ts) is behind More, as in Office. */
[data-office-gallery][mode='inline'] .strip > .tile[data-strip-clipped] {
	visibility: hidden;
}
[data-office-gallery][mode='inline'] .trigger {
	border-radius: 0 var(--office-radius-sm) var(--office-radius-sm) 0;
	background: var(--office-gallery-strip-background);
}
[data-office-gallery] .trigger.command {
	border-color: transparent;
	background: transparent;
	justify-content: flex-start;
}
[data-office-gallery] .trigger.command:hover:not(:disabled) {
	border-color: var(--office-border);
	background: var(--office-selected);
}
[data-office-gallery] .trigger.command svg {
	color: var(--office-command-icon-color);
}
[data-office-gallery] .trigger.command-large {
	flex-direction: column;
	align-items: center;
	justify-content: flex-start;
	gap: var(--office-space-0);
	min-width: var(--office-gallery-command-min-width);
	max-width: var(--office-gallery-command-max-width);
	height: var(--office-gallery-command-height);
	padding: var(--office-space-1);
	font-size: var(--office-font-size-2xs);
	line-height: var(--office-line-height-tight);
	white-space: normal;
	text-align: center;
}
[data-office-gallery] .trigger.command-large svg {
	width: var(--office-gallery-command-icon);
	height: var(--office-gallery-command-icon);
}
[data-office-gallery] .popup {
	box-sizing: border-box;
	position: fixed;
	z-index: var(--office-z-popover);
	max-width: calc(100vw - var(--office-space-4));
	max-height: var(--office-gallery-popup-max-height);
	overflow: auto;
	padding: var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--_office-look-menu-radius, var(--office-radius-md));
	background: var(--office-popover);
	color: var(--office-popover-foreground);
	box-shadow: var(--_office-look-menu-shadow, var(--office-shadow-lg));
}
[data-office-gallery] .popup[hidden] {
	display: none;
}
[data-office-gallery] .grid {
	display: grid;
	gap: var(--office-space-1);
	width: max-content;
	max-width: 100%;
}
[data-office-gallery] .heading {
	margin: var(--office-space-1) 0 var(--office-space-1-5);
	font-size: var(--office-font-size-xs);
	font-weight: var(--office-font-weight-bold);
}
[data-office-gallery] .section + .section {
	margin-top: var(--office-space-2-5);
}
[data-office-gallery][mode='panel'] {
	display: block;
}
[data-office-gallery][mode='panel'] .grid {
	width: 100%;
}
[data-office-gallery][mode='panel']:not([compact]) .tile {
	flex-direction: column;
	gap: var(--office-space-1);
	width: 100% !important;
	height: auto !important;
	min-height: var(--office-target-size-touch);
	padding: var(--office-space-1);
}
/* A compact panel's tiles share its width, so a row of touch-size tiles never runs past a narrow
   pane; the preview keeps its size in the middle. */
[data-office-gallery][mode='panel'][compact] .tile {
	width: 100% !important;
	min-width: 0;
}
[data-office-gallery][mode='panel'] .tile-label {
	font-size: var(--office-font-size-xs);
}
[data-office-gallery][mode='panel'] .tile svg {
	width: var(--office-gallery-preview-width);
	height: var(--office-gallery-preview-height);
}
/* A labelled list (Borders): one entry per row, its preview beside its name. */
[data-office-gallery] .section.list .grid {
	gap: 0;
	width: auto;
	min-width: 12rem;
}
[data-office-gallery] .section.list .tile {
	justify-content: flex-start;
	gap: var(--office-space-2);
	width: 100%;
	padding: var(--office-space-0) var(--office-space-2);
	border-color: transparent;
	background: transparent;
	font-size: var(--office-font-size-sm);
	text-align: start;
	white-space: nowrap;
}
[data-office-gallery] .section.list .tile svg {
	flex: none;
	width: var(--office-gallery-preview-width);
	height: var(--office-gallery-preview-height);
}
/* The colour dialog behind a footer command (More Colors): opened by script, never seen itself. */
[data-office-gallery] .footer-color-input {
	position: absolute;
	inset-inline-start: 0;
	bottom: 0;
	width: 1px;
	height: 1px;
	padding: 0;
	border: 0;
	opacity: 0;
	pointer-events: none;
}
[data-office-gallery] .footer {
	display: flex;
	flex-direction: column;
	margin-top: var(--office-space-2);
	padding-top: var(--office-space-1);
	border-top: var(--office-border-width) solid var(--office-border);
}
[data-office-gallery] .footer-item,
[data-office-gallery] .tile-menu-item {
	display: block;
	padding: var(--office-space-1) var(--office-space-2);
	border-color: transparent;
	background: transparent;
	font-size: var(--office-font-size-sm);
	text-align: start;
	white-space: nowrap;
}
[data-office-gallery] .tile-menu {
	box-sizing: border-box;
	position: fixed;
	z-index: calc(var(--office-z-popover) + 1);
	display: flex;
	flex-direction: column;
	min-width: 12rem;
	padding: var(--office-space-1);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--_office-look-menu-radius, var(--office-radius-md));
	background: var(--office-popover);
	color: var(--office-popover-foreground);
	box-shadow: var(--_office-look-menu-shadow, var(--office-shadow-lg));
}
@media (pointer: coarse), (max-width: 1023px) {
	[data-office-gallery] .trigger,
	[data-office-gallery] .tile {
		min-height: var(--office-target-size-touch);
		min-width: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	[data-office-gallery] button,
	[data-office-gallery] .popup {
		color: ButtonText;
		background: Canvas;
		border-color: ButtonText;
	}
	[data-office-gallery] button:disabled {
		color: GrayText;
		opacity: 1;
	}
	[data-office-gallery] button:focus-visible,
	[data-office-gallery] .tile[aria-pressed='true'] {
		outline: var(--office-focus-width) solid Highlight;
		border-color: Highlight;
	}
}
`,tt=Ue(Ft),ge=new WeakSet;function Nt(e){let t=e.getRootNode();if(ge.has(t))return;let i=e.ownerDocument,o=i.defaultView?.CSSStyleSheet;if(o&&"adoptedStyleSheets"in t&&"replaceSync"in o.prototype)try{let a=new o;a.replaceSync(tt),t.adoptedStyleSheets=[...t.adoptedStyleSheets,a],ge.add(t);return}catch{}let r=i.createElement("style");r.dataset.officeGalleryStyles="",r.textContent=tt,(t.nodeType===9?i.head:t).append(r),ge.add(t)}var Bt="data-strip-clipped";function it(e){let t=e.getBoundingClientRect();for(let i of e.querySelectorAll(":scope > .tile")){let o=i.getBoundingClientRect(),r=t.width>0&&(o.right>t.right+.5||o.left<t.left-.5);i.toggleAttribute(Bt,r)}}var Kt=class{#t=null;#e;observe(e){e!==this.#t&&(this.disconnect(),this.#t=e,e&&typeof ResizeObserver=="function"&&(this.#e=new ResizeObserver(()=>it(e)),this.#e.observe(e))),e&&it(e)}disconnect(){this.#e?.disconnect(),this.#e=void 0,this.#t=null}},at=["image/png","image/jpeg","image/gif","image/bmp"];function jt(e,t){return!at.includes(e.type)||e.size===0||e.size>t?Promise.resolve({refused:!0}):new Promise(i=>{let o=new FileReader;o.onload=()=>i(typeof o.result=="string"?{data:o.result}:{refused:!0}),o.onerror=()=>i({refused:!0}),o.readAsDataURL(e)})}function Wt(e,t=Number.POSITIVE_INFINITY){let i=e.createElement("input");return i.type="file",i.accept=at.join(","),new Promise(o=>{i.addEventListener("cancel",()=>o(void 0),{once:!0}),i.addEventListener("change",()=>{let r=i.files?.[0];o(r?jt(r,t):void 0)},{once:!0}),i.click()})}var Vt=class extends S{static pickEvent="office-gallery-pick";static previewEvent="office-gallery-preview";static previewEndEvent="office-gallery-preview-end";static previewDelayMs=120;static previewEndDelayMs=60;static triggerAttribute="data-gallery";static popupAttribute="data-gallery-popup";static itemAttribute="data-gallery-item";static compactAttribute=null;static styles=$(Ht);static get observedAttributes(){return[...super.observedAttributes,"mode","chevron-only","icon","compact"]}model;locked=!1;opened=!1;previewing;previewStartTimer;previewEndTimer;menu;attributeChangedCallback(e,t,i){super.attributeChangedCallback(e,t,i),e==="mode"&&i==="panel"&&this.close(),this.requestUpdate()}get state(){return this.model}set state(e){let t=e??void 0,i=t?JSON.stringify(t):"";this.stateJson===i&&this.hasUpdated||(this.stateJson=i,this.model=t,this.pruneParsed(t),this.requestUpdate("state"))}stateJson="";parsed=new Map;parsedPreview(e,t){let i=this.liveMarkup(t)??t.preview;if(!i)return null;let o=`${e}::${t.id}`,r=this.parsed.get(o);if(r?.markup===i)return r.node;let a=ve(this.ownerDocument,i);return this.parsed.set(o,{markup:i,node:a}),a}liveMarkup(e){}tilesRendered(){}pruneParsed(e){let t=new Set;for(let i of e?.inline??[])t.add(`inline::${i.id}`);for(let i of e?.sections??[])for(let o of i.items)t.add(`${i.title??""}::${o.id}`);for(let i of this.parsed.keys())t.has(i)||this.parsed.delete(i)}get disabled(){return this.locked}set disabled(e){this.locked=h(e),this.requestUpdate("disabled")}get open(){return this.opened}set open(e){let t=h(e)&&!this.unavailable()&&this.getAttribute("mode")!=="panel";if(t!==this.opened&&(this.opened=t,this.cleanup(),this.requestUpdate("open"),t&&this.isConnected)){let i=this.ownerDocument;i.addEventListener("pointerdown",this.onOutside,!0),i.addEventListener("keydown",this.onEscape),i.defaultView?.addEventListener("resize",this.position),i.addEventListener("scroll",this.position,!0),this.position()}}close(){this.endPreview(!0),this.closeMenu(),this.open=!1}dismiss(){clearTimeout(this.previewStartTimer),this.previewStartTimer=void 0,this.closeMenu(),this.open=!1}canPreview(){return this.model?.preview===!0&&!this.model.command&&!this.unavailable()&&this.getAttribute("mode")!=="panel"}startPreview(e){if(!this.canPreview()||this.menu||(clearTimeout(this.previewEndTimer),this.previewing===e))return;clearTimeout(this.previewStartTimer);let t=()=>{let o=this.model;!o||!this.canPreview()||(this.previewing=e,this.fire(this.constructor.previewEvent,{gallery:o.id,itemId:e}))},i=this.constructor;this.previewing!==void 0?t():this.previewStartTimer=setTimeout(t,i.previewDelayMs)}endPreview(e=!1){if(clearTimeout(this.previewStartTimer),this.previewStartTimer=void 0,clearTimeout(this.previewEndTimer),this.previewEndTimer=void 0,this.previewing===void 0)return;let t=()=>{this.previewEndTimer=void 0;let o=this.model;this.previewing!==void 0&&(this.previewing=void 0,this.fire(this.constructor.previewEndEvent,{gallery:o?.id??""}))},i=this.constructor;e?t():this.previewEndTimer=setTimeout(t,i.previewEndDelayMs)}findItem(e){for(let t of this.model?.sections??[]){let i=t.items.find(o=>o.id===e);if(i)return i}return this.model?.inline?.find(t=>t.id===e)}openMenu(e,t,i){this.unavailable()||!this.findItem(e)?.actions?.length||(this.endPreview(!0),this.menu={itemId:e,x:t,y:i},this.ownerDocument.addEventListener("pointerdown",this.onMenuOutside,!0),this.requestUpdate())}closeMenu(){this.menu&&(this.menu=void 0,this.ownerDocument.removeEventListener("pointerdown",this.onMenuOutside,!0),this.requestUpdate())}onMenuOutside=e=>{e.composedPath().some(t=>t.classList?.contains("tile-menu"))||this.closeMenu()};onTileContextMenu(e,t){this.findItem(t)?.actions?.length&&(e.preventDefault(),e.stopPropagation(),this.openMenu(t,e.clientX,e.clientY))}onMenuKey(e){let t=Array.from(e.currentTarget.querySelectorAll("button")),i=t.indexOf(e.target);if(e.key==="Escape"){e.preventDefault(),e.stopPropagation();let o=this.menu?.itemId;this.closeMenu();let r=this.constructor;this.querySelector(`[${r.itemAttribute}="${o}"]`)?.focus()}else if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault(),e.stopPropagation();let o=e.key==="ArrowDown"?1:-1;t[(i+o+t.length)%t.length]?.focus()}else e.key==="Tab"&&this.closeMenu()}menuTemplate(){let e=this.menu,t=e?this.findItem(e.itemId):void 0;return!e||!t?.actions?.length?"":s`<div
			class="tile-menu"
			role="menu"
			aria-label=${t.label}
			style="left:${e.x}px;top:${e.y}px"
			@keydown=${this.onMenuKey}
		>
			${t.actions.map(i=>s`<button
						type="button"
						role="menuitem"
						class="tile-menu-item"
						data-gallery-action=${i.id}
						@click=${()=>this.pick(e.itemId,i.id)}
						>${i.label}</button
					>`)}
		</div>`}get trigger(){return this.ensureRendered(),this.querySelector(".trigger")}get popup(){this.ensureRendered();let e=this.querySelector(".popup");if(e)return e;let t=this.constructor.popupAttribute,i=this.state?.id;return i===void 0?this.closedPopup.removeAttribute(t):this.closedPopup.setAttribute(t,i),this.closedPopup}closedPopup=Object.assign(this.ownerDocument.createElement("div"),{className:"popup",hidden:!0});triggerIcon(){let e=this.model?.command?.icon??this.getAttribute("icon");if(!e)return null;let t=this.iconNode??=he(this.ownerDocument);return Ke(t,e)?t:null}iconNode;emptyIcon;stripFit=new Kt;connectedCallback(){this.setAttribute("data-office-gallery",""),Nt(this),super.connectedCallback(),this.markHost()}markHost(){this.isConnected&&(this.toggleAttribute("data-command",!!this.model?.command),this.toggleAttribute("data-command-large",!!this.model?.command?.large))}disconnectedCallback(){super.disconnectedCallback(),this.stripFit.disconnect(),this.close(),this.cleanup(),clearTimeout(this.previewStartTimer),clearTimeout(this.previewEndTimer)}unavailable(){let e=this.model;return this.locked||!e||e.disabled===!0||!e.sections.some(t=>t.items.length>0)}pick(e,t){let i=this.model;this.unavailable()||!i||!(i.sections.some(o=>o.items.some(r=>r.id===e))||i.footer?.some(o=>o.id===e))||(this.dismiss(),this.getAttribute("mode")!=="panel"&&this.trigger.focus(),this.fire(this.constructor.pickEvent,t===void 0?{gallery:i.id,itemId:e}:{gallery:i.id,itemId:e,action:t}),this.endPreview(!0))}onTrigger(){if(this.model?.command){this.pick(this.model.sections[0]?.items[0]?.id??"");return}this.open=!this.open}onKey(e){let t=this.getAttribute("mode")==="panel";if(t||this.open){let o=e.target.closest(".tile"),r=o?.closest(".section"),a=Array.from((t?r:this.popup)?.querySelectorAll(".tile:not(:disabled)")??[]),n=o?a.indexOf(o):-1,c=this.model?.sections[Array.from(this.querySelectorAll(".section")).indexOf(r)]?.columns??1,f={ArrowRight:1,ArrowLeft:-1,ArrowDown:c,ArrowUp:-c}[e.key],l=e.key==="Home"?0:e.key==="End"?a.length-1:f===void 0?-1:(n+f+a.length)%a.length;if(n>=0&&l>=0){e.preventDefault(),e.stopPropagation(),a[l]?.focus(),t&&!this.hasAttribute("compact")&&a[l]?.click();return}if(t)return}let i=this.trigger;e.key==="Escape"&&this.open&&(e.stopPropagation(),e.preventDefault(),this.close(),i.focus()),e.key==="ArrowDown"&&e.target===i&&(e.stopPropagation(),e.preventDefault(),this.open=!0,this.popup.querySelector("button:not(:disabled)")?.focus()),(e.key==="Enter"||e.key===" ")&&e.stopPropagation()}onTileKey(e,t){if(e.key!=="ContextMenu"&&!(e.key==="F10"&&e.shiftKey)||!this.findItem(t)?.actions?.length)return;e.preventDefault(),e.stopPropagation();let i=e.currentTarget.getBoundingClientRect();this.openMenu(t,i.left,i.bottom)}onOutside=e=>{e.composedPath().includes(this)||this.close()};onEscape=e=>{e.key==="Escape"&&(e.stopPropagation(),this.close(),this.trigger.focus())};position=()=>{let e=this.ownerDocument.defaultView,t=this.querySelector(".popup");if(!e||!t)return;let i=Fe(t,this.trigger.getBoundingClientRect());if(!i)return;let{left:o,top:r}=i,a=t.getBoundingClientRect();a.width>0&&(a.left!==o||a.top!==r)&&(t.style.left=`${2*o-a.left}px`,t.style.top=`${2*r-a.top}px`)};cleanup(){let e=this.ownerDocument;e.removeEventListener("pointerdown",this.onOutside,!0),e.removeEventListener("keydown",this.onEscape),e.defaultView?.removeEventListener("resize",this.position),e.removeEventListener("scroll",this.position,!0)}tile(e,t,i,o,r,a=!1){let{itemAttribute:n,compactAttribute:c}=this.constructor,f=this.parsedPreview(e,t);return F`<button
			type="button"
			class="tile"
			${I(c??"")}
			${I(n)}=${t.id}
			?disabled=${r}
			aria-pressed=${String(t.applied===!0)}
			aria-label=${t.label}
			title=${t.title??t.label}
			style=${a?`--office-gallery-preview-width:${i}px;--office-gallery-preview-height:${o}px`:`width:${i+6}px;height:${o+6}px;--office-gallery-preview-width:${i}px;--office-gallery-preview-height:${o}px`}
			@click=${()=>this.pick(t.id)}
			@pointerenter=${l=>{l.pointerType!=="touch"&&this.startPreview(t.id)}}
			@pointerleave=${()=>this.endPreview()}
			@focus=${l=>{l.currentTarget.matches(":focus-visible")&&this.startPreview(t.id)}}
			@blur=${()=>this.endPreview()}
			@contextmenu=${l=>this.onTileContextMenu(l,t.id)}
			@keydown=${l=>this.onTileKey(l,t.id)}
		>${f}${a||this.getAttribute("mode")==="panel"&&!this.hasAttribute("compact")?s`<span class="tile-label">${t.label}</span>`:""}</button>`}lightTemplate(){let e=this.constructor,t=this.model,i=this.unavailable(),o=t?.label??"";if(this.getAttribute("mode")==="panel")return s`<div class="gallery-panel" role="group" aria-label=${o} @keydown=${this.onKey}
				>${(t?.sections??[]).map(p=>this.section(p,i))}</div
			>`;let r=this.getAttribute("mode")==="inline"&&!this.hasAttribute("chevron-only"),a=this.hasAttribute("chevron-only"),n=t?.command,c=t?.sections[0],f=t?.inline??c?.items??[],l=n?n.hint??o:r?t?.moreLabel??`More ${o}`:o,d=this.triggerIcon()??(this.emptyIcon??=he(this.ownerDocument)),u=F`<button
			type="button"
			class="trigger${n?" command":""}${n?.large?" command-large":""}"
			${I(e.compactAttribute??"")}
			${I(e.triggerAttribute)}=${g(t?.id)}
			title=${i?t?.disabledReason??l:l}
			aria-label=${n?o:l}
			aria-description=${g(i?t?.disabledReason:void 0)}
			aria-pressed=${g(n?.pressed)}
			aria-haspopup=${g(n?void 0:"dialog")}
			aria-expanded=${g(n||!t?void 0:String(this.opened))}
			?disabled=${!t||i}
			@click=${this.onTrigger}
		>${n||!r&&!a?s`${d}<span>${o}</span>`:""}${n?"":s`<span aria-hidden="true">⌄</span>`}</button>`,m=F`<div
			class="popup"
			role="dialog"
			aria-label=${o}
			${I(e.popupAttribute)}=${g(t?.id)}
		>${(t?.sections??[]).map(p=>this.section(p,i))}${this.footer(i)}</div>`;return s`<span class="gallery-view" @keydown=${this.onKey}>
			<div class="strip" ?hidden=${!r} style=${r?"":"display:none"}>
				${r?M(f,p=>p.id,p=>this.tile("inline",p,c?.tileWidth??40,c?.tileHeight??30,i)):""}
			</div>
			${u}${this.opened?m:""}${this.menuTemplate()}${t?.footer?.some(p=>p.input==="color")?s`<input
							type="color"
							class="footer-color-input"
							tabindex="-1"
							aria-hidden="true"
							@change=${this.onColorInput}
						/>`:""}
		</span>`}footer(e){let t=this.model?.footer??[];return t.length===0?"":s`<div class="footer" role="group">
			${t.map(i=>s`<button
						type="button"
						class="footer-item"
						data-gallery-footer=${i.id}
						?disabled=${e}
						@click=${()=>this.onFooter(i)}
						>${i.label}</button
					>`)}
		</div>`}onFooter(e){if(e.input==="color"){let t=this.querySelector(".footer-color-input");if(!t)return;t.dataset.galleryFooterInput=e.id,t.value=/^#[0-9a-f]{6}$/iu.test(e.value??"")?e.value:"#000000",this.dismiss(),t.click();return}if(e.input==="picture"){this.dismiss(),Wt(this.ownerDocument,e.maxBytes).then(t=>{!t||!this.isConnected||("data"in t?this.pick(e.id,t.data):this.fire("office-gallery-picture-refused",{gallery:this.model?.id??"",itemId:e.id,maxBytes:e.maxBytes}))});return}if(e.input==="eyedropper"){let t=Gt(this.ownerDocument);this.dismiss(),(t?new t().open().then(i=>i.sRGBHex):import("./TCPFP3WL.js").then(i=>i.pickColorByClickFallback())).then(i=>{i&&this.isConnected&&this.pickColor(e.id,i)}).catch(()=>{});return}this.pick(e.id)}pickColor(e,t){let i=t.trim().toLowerCase();/^#[0-9a-f]{6}$/u.test(i)&&this.pick(e,i)}onColorInput=e=>{let t=e.currentTarget,i=t.dataset.galleryFooterInput;i&&this.pickColor(i,t.value)};section(e,t){let i=e.list===!0;return s`<section class="section${i?" list":""}">
			${e.title?s`<div class="heading">${e.title}</div>`:""}
			<div
				class="grid"
				style="grid-template-columns:repeat(${i?1:e.columns}, minmax(0, 1fr))"
			>
				${M(e.items,o=>o.id,o=>this.tile(e.title??"",o,e.tileWidth,e.tileHeight,t,i))}
			</div>
		</section>`}render(){return s`<slot></slot>`}updated(){if(this.model&&this.unavailable()&&this.opened&&this.close(),this.detachedFirstRender)return;_e(this.lightTemplate(),this,{host:this}),this.markHost(),this.stripFit.observe(this.getAttribute("mode")==="inline"?this.querySelector(":scope > .gallery-view > .strip"):null),this.opened&&this.position(),this.tilesRendered();let e=this.querySelector(".tile-menu");e&&!e.contains(this.ownerDocument.activeElement)&&e.querySelector("button")?.focus()}};function Gt(e){let t=e.defaultView;return typeof t?.EyeDropper=="function"?t.EyeDropper:void 0}var Yt=k("office-ui-gallery",()=>Vt),Xt=`:host {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-3);
	font-family: var(--office-font);
	font-size: var(--office-font-size);
	color: var(--office-foreground);
}
/* Keep the current chart preview and grouping on screen when the catalogue is long. */
:host([change-only]) office-ui-gallery {
	max-height: min(45vh, 28rem);
	overflow: auto;
	overscroll-behavior: contain;
}
@media (min-width: 760px) {
	:host([change-only]) {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		grid-template-rows: auto auto 1fr;
		align-items: start;
	}
	:host([change-only]) office-ui-gallery {
		grid-row: 1 / 4;
		max-height: min(65vh, 32rem);
	}
	:host([change-only]) .preview {
		grid-column: 2;
		grid-row: 1;
	}
	:host([change-only]) .field {
		grid-column: 2;
		grid-row: 2;
	}
}
[hidden] {
	display: none !important;
}
.field {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
}
.field > span {
	font-size: var(--office-font-size-sm);
	color: var(--office-muted-foreground);
}
.field small {
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-2xs);
}
input,
select,
textarea {
	box-sizing: border-box;
	width: 100%;
	min-height: var(--office-control-height-md);
	padding: var(--office-space-1) var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
	color: inherit;
	font: inherit;
}
textarea {
	font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
	resize: vertical;
}
input:focus-visible,
select:focus-visible,
textarea:focus-visible,
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: 0;
}
.preview {
	display: flex;
	align-items: center;
	justify-content: center;
	aspect-ratio: 360 / 220;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
}
.preview svg {
	max-width: 100%;
	height: auto;
}
`,ot={chartType:"Chart type",grouping:"Grouping",title:"Chart title",data:"Chart data",dataHint:"One row per line, values separated by tabs or commas. The first row names the series.",preview:"Preview"},rt={width:96,height:60},Jt={width:360,height:220},Qt=class extends S{static styles=$(Xt);static properties={changeOnly:{type:Boolean,attribute:"change-only",reflect:!0}};choice={type:"",grouping:"",title:""};typeList=[];groupingList=[];grouped=[];text=ot;draw;constructor(){super(),this.changeOnly=!1}get types(){return this.typeList}set types(e){this.typeList=e,!this.choice.type&&e[0]&&(this.choice={...this.choice,type:e[0].id}),this.requestUpdate("types")}get groupings(){return this.groupingList}set groupings(e){this.groupingList=e,!this.choice.grouping&&e[0]&&(this.choice={...this.choice,grouping:e[0].id}),this.requestUpdate("groupings")}get groupedTypes(){return this.grouped}set groupedTypes(e){this.grouped=e,this.requestUpdate("groupedTypes")}get labels(){return this.text}set labels(e){this.text={...ot,...e},this.requestUpdate("labels")}get drawPreview(){return this.draw}set drawPreview(e){this.draw=e,this.requestUpdate("drawPreview")}get value(){return{...this.choice}}set value(e){this.choice={...e},this.requestUpdate("value")}edit(e){this.choice={...this.choice,...e},this.requestUpdate("value"),this.fire("office-chart-change",this.value)}picked(e){let t=e.detail.itemId;this.typeList.some(i=>i.id===t)&&this.edit({type:t})}svg(e,t){try{return this.draw?.(e,Jt,t)??""}catch{return""}}updated(){let e=this.renderRoot.querySelector("office-ui-gallery");e&&(e.state={id:"chart-type",label:this.text.chartType,sections:[{columns:this.changeOnly?3:4,tileWidth:rt.width,tileHeight:rt.height,items:this.typeList.map(i=>({id:i.id,label:i.label,applied:i.id===this.choice.type,preview:this.svg({...this.choice,type:i.id,title:""},!0)}))}]});let t=this.renderRoot.querySelector(".preview");if(t){let i=ve(this.ownerDocument,this.svg(this.choice,!1));t.replaceChildren(...i?[i]:[])}}render(){Yt(this.ownerDocument.defaultView?.customElements);let e=this.text,t=this.groupingList.length>0&&this.grouped.includes(this.choice.type);return s`<office-ui-gallery
				mode="panel"
				@office-gallery-pick=${i=>this.picked(i)}
			></office-ui-gallery
			>${t?s`<label class="field"
							><span>${e.grouping}</span
							><select
								data-key="grouping"
								aria-label=${e.grouping}
								@change=${i=>this.edit({grouping:i.target.value})}
								>${this.groupingList.map(i=>s`<option
											value=${i.id}
											?selected=${i.id===this.choice.grouping}
											>${i.label}</option
										>`)}</select
							></label
						>`:b}${this.changeOnly?b:s`<label class="field"
							><span>${e.title}</span
							><input
								data-key="title"
								type="text"
								aria-label=${e.title}
								.value=${this.choice.title}
								@input=${i=>this.edit({title:i.target.value})}
						/></label>`}${this.choice.data===void 0||this.changeOnly?b:s`<label class="field"
							><span>${e.data}</span
							><textarea
								data-key="data"
								rows="5"
								spellcheck="false"
								aria-label=${e.data}
								.value=${this.choice.data}
								@input=${i=>this.edit({data:i.target.value})}
							></textarea
							><small>${e.dataHint}</small></label
						>`} <div class="preview" role="img" aria-label=${e.preview}></div>`}},aa=k("office-ui-chart-picker",()=>Qt);var st={x:0,y:0,label:"",items:[]};function B(e,t,i){let o=e.length;for(let r=1;r<=o;r+=1){let a=((t+i*r)%o+o)%o;if(!e[a]?.disabled)return a}return-1}function nt(e,t,i){let o=i.toLowerCase(),r=[...o].every(n=>n===o[0]),a=r?o[0]:o;for(let n=r?1:0;n<=e.length;n+=1){let c=(t+n+e.length)%e.length,f=e[c];if(f&&!f.disabled&&f.label.trim().toLowerCase().startsWith(a??""))return c}return-1}function me(e){let t=e.margin??8,i=e.viewportWidth-e.width-t,o=e.viewportHeight-e.height-t;return{left:Math.max(t,e.width>0?Math.min(e.x,i):e.x),top:Math.max(t,e.height>0?Math.min(e.y,o):e.y)}}var Zt=`/* Switch metrics are tokens so a host (a title bar) can size it: --office-switch-width, -height,
 * -border-width, -knob-size, -knob-offset, -knob-travel, -track, -track-on, -thumb, -thumb-on. */
:host {
	--_w: var(--office-switch-width);
	--_h: var(--office-switch-height);
	--_b: var(--office-switch-border-width);
	--_k: var(--office-switch-knob-size);
	--_o: var(--office-switch-knob-offset);
	display: inline-block;
	box-sizing: border-box;
	position: relative;
	width: var(--_w);
	height: var(--_h);
	flex: none;
	border: var(--_b) solid var(--office-switch-border);
	border-radius: var(--office-radius-full);
	background: var(--office-switch-track);
	cursor: pointer;
	vertical-align: middle;
	touch-action: manipulation;
	transition: background-color var(--office-duration);
}
.knob {
	display: block;
	position: absolute;
	top: calc((var(--_h) - 2 * var(--_b) - var(--_k)) / 2);
	left: var(--_o);
	width: var(--_k);
	height: var(--_k);
	border-radius: 50%;
	background: var(--office-switch-thumb);
	box-shadow: var(--office-shadow-sm);
	transition: transform var(--office-duration);
}
:host([checked]) {
	border-color: var(--office-switch-track-on);
	background: var(--office-switch-track-on);
}
:host([checked]) .knob {
	transform: translateX(
		var(--office-switch-knob-travel, calc(var(--_w) - var(--_k) - 2 * var(--_o) - 2 * var(--_b)))
	);
	background: var(--office-switch-thumb-on);
}
:host(:focus-visible) {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
:host([disabled]) {
	opacity: 0.5;
	cursor: not-allowed;
}
svg {
	display: none;
}

@media (pointer: coarse), (max-width: 767px) {
	:host {
		--_w: var(--office-switch-width-touch);
		--_h: var(--office-switch-height-touch);
		--_k: var(--office-switch-knob-size-touch);
	}
}
@media (forced-colors: active) {
	:host {
		border-color: CanvasText;
		background: Canvas;
		forced-color-adjust: none;
	}
	.knob {
		background: CanvasText;
	}
	:host([checked]) {
		border-color: Highlight;
		background: Highlight;
	}
	:host([checked]) .knob {
		background: HighlightText;
	}
}
`,ei=class extends je{static styles=$(Zt);semantics="switch";render(){return s`${this.renderCheck()}<span class="knob" part="knob"></span>`}},ct=k("office-ui-switch",()=>ei),ti=`:host {
	display: block;
}
:host([hidden]) {
	display: none;
}
button {
	box-sizing: border-box;
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
	width: 100%;
	min-height: var(--office-target-size);
	padding: 0 var(--office-space-2-5) 0 var(--office-space-2);
	border: 0;
	border-radius: var(--office-radius-sm);
	background: transparent;
	color: inherit;
	font: inherit;
	font-size: var(--office-font-size-sm);
	text-align: start;
	cursor: pointer;
}
button:hover:not(:disabled),
button:focus-visible {
	background: var(--office-surface);
	outline: none;
}
button:disabled {
	cursor: not-allowed;
}
button:disabled:not([aria-describedby]),
button:disabled[aria-describedby] #label,
button:disabled[aria-describedby] .check,
button:disabled[aria-describedby] svg {
	opacity: 0.5;
}
#description {
	display: block;
	max-inline-size: 32ch;
	padding-block-end: var(--office-space-1);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
	white-space: normal;
}
.check {
	width: var(--office-icon-size);
	text-align: center;
}
svg {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	flex: none;
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
svg:not([data-painted]) {
	visibility: hidden;
}

@media (forced-colors: active) {
	button:focus-visible {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
}
`,dt=class extends S{static shadowRootOptions={..._.shadowRootOptions,delegatesFocus:!0};static styles=$(ti);static properties={label:{type:String},icon:{type:String},command:{type:String},description:{type:String},checked:{type:String},disabled:x};static get observedAttributes(){return[...super.observedAttributes,"title"]}constructor(){super(),this.label="",this.icon=null,this.command=null,this.description=null,this.checked=null,this.disabled=!1}attributeChangedCallback(e,t,i){super.attributeChangedCallback(e,t,i),e==="title"&&this.requestUpdate()}focus(e){this.renderRoot.querySelector("button")?.focus(e)}onClick(){!h(this.disabled)&&this.command&&this.fire("office-command",{command:this.command})}render(){let e=this.checked!==null,t=e&&this.checked!=="false";return s`
			<button
				type="button"
				tabindex="-1"
				role=${e?"menuitemcheckbox":"menuitem"}
				aria-checked=${g(e?String(t):void 0)}
				aria-labelledby=${g(this.description?"label":void 0)}
				aria-describedby=${g(this.description?"description":void 0)}
				title=${this.getAttribute("title")??""}
				?disabled=${h(this.disabled)}
				@click=${this.onClick}
			>
				<span class="check" aria-hidden="true">${t?"\u2713":""}</span>${A(this.icon)}<span>
					<span id="label">${this.label}</span>${this.description?s`<span id="description">${this.description}</span>`:""}
				</span>
			</button>
		`}},ii=k("office-ui-menu-item",()=>dt),oi=`:host {
	display: inline-flex;
	vertical-align: middle;
}
:host([submenu]) {
	display: flex;
}
:host([submenu]) .wrap {
	width: 100%;
}
:host([submenu]) .main {
	flex: 1;
	justify-content: flex-start;
	padding-left: var(--office-space-6);
}
.wrap {
	display: inline-flex;
	align-items: stretch;
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
}
:host([variant='stacked']) .wrap {
	flex-direction: column;
}
button {
	box-sizing: border-box;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: var(--office-space-1);
	min-width: var(--office-target-size);
	min-height: var(--office-target-size);
	padding: 0 var(--office-space-1-5);
	border: 0;
	border-radius: var(--office-radius);
	background: transparent;
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size-sm);
	cursor: pointer;
	white-space: nowrap;
}
:host([variant='stacked']) .main {
	flex-direction: column;
	padding: var(--office-space-1) var(--office-space-1-5) 0;
}
/* WCAG 2.5.8: the stacked caret is a minimum-size target. Its face keeps the icon height, as in Office;
   the rest is a clear border that hangs below the control, so nothing moves. */
:host([variant='stacked']) .caret {
	/* The WCAG minimum target is the control height. */
	--_hang: calc(var(--office-control-height) - var(--office-icon-size-md));
	min-height: calc(var(--office-icon-size-md) + var(--_hang));
	margin-bottom: calc(-1 * var(--_hang));
	padding: 0 var(--office-space-1-5) var(--office-space-0);
	border-bottom: var(--_hang) solid transparent;
	background-clip: padding-box;
}
:host([variant='stacked']) .caret:is(:hover, [aria-expanded='true']) {
	background-clip: padding-box;
}
:host([variant='stacked']:not([command])) .main {
	padding-bottom: 0;
}
.wrap:hover:not(.disabled) {
	border-color: var(--office-border);
}
button:hover:not(:disabled) {
	background: var(--office-surface);
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
button:disabled {
	opacity: 0.5;
	cursor: not-allowed;
}
button[aria-expanded='true'] {
	background: var(--office-surface);
}
.caret svg {
	width: var(--office-icon-size-sm);
	height: var(--office-icon-size-sm);
}
svg {
	width: var(--office-icon-size-ml);
	height: var(--office-icon-size-ml);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
svg:not([data-painted]) {
	display: none;
}
.panel {
	position: fixed;
	inset: auto;
	margin: 0;
	min-width: var(--office-menu-min-width);
	padding: var(--office-space-1);
	box-sizing: border-box;
	background: var(--office-background);
	color: var(--office-foreground);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--_office-look-menu-radius, var(--office-radius));
	box-shadow: var(--_office-look-menu-shadow, var(--office-shadow));
}
.panel[hidden] {
	display: none;
}

@media (forced-colors: active) {
	button {
		color: ButtonText;
	}
	button:disabled {
		color: GrayText;
	}
	.panel {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
}
`;function lt(e){for(let t=e.parentElement;t;t=t.parentElement)if(t instanceof ft)return t}var ft=class Z extends S{static styles=$(oi);static properties={label:{type:String},icon:{type:String},command:{type:String,reflect:!0},keyshortcuts:{type:String},disabled:x,mainDisabled:{attribute:"main-disabled",...x},submenu:x,iconOnly:{attribute:"icon-only",...x},open:{state:!0}};outside;static get observedAttributes(){return[...super.observedAttributes,"title"]}constructor(){super(),this.label="",this.icon=null,this.command=null,this.keyshortcuts=null,this.disabled=!1,this.mainDisabled=!1,this.submenu=!1,this.iconOnly=!1,this.open=!1,this.addEventListener("office-command",t=>{t.target!==this&&this.hide(!0)})}attributeChangedCallback(t,i,o){super.attributeChangedCallback(t,i,o),t==="title"&&this.requestUpdate()}disconnectedCallback(){super.disconnectedCallback(),this.hide(!1)}get panel(){return this.renderRoot.querySelector(".panel")}get split(){return this.command!==null}get nativePopover(){return typeof(this.panel??HTMLElement.prototype).showPopover=="function"}items(){return[...this.querySelectorAll("*")].filter(t=>(t instanceof dt||t instanceof Z&&h(t.submenu)||t.hasAttribute("data-menu-item"))&&!h(t.disabled)&&!t.hidden&&lt(t)===this)}focus(t){this.renderRoot.querySelector(this.split&&h(this.mainDisabled)?".caret":".main")?.focus(t)}toggle(){if(h(this.submenu)){this.show(0);return}this.open?this.hide(!0):this.show(0)}show(t){if(h(this.disabled))return;if(this.open){this.items()[t]?.focus();return}this.fire("office-menu-open",{});let i=lt(this);for(let n of i?.items()??[])n!==this&&n instanceof Z&&n.hide(!1);let o=this.panel,r=this.renderRoot.querySelector(".wrap");if(!o||!r)return;let a=r.getBoundingClientRect();o.style.left=`${Math.round(a.left)}px`,o.style.top=`${Math.round(a.bottom+2)}px`,o.hasAttribute("popover")?o.showPopover?.():(this.outside=n=>{n.composedPath().includes(this)||this.hide(!1)},this.ownerDocument.addEventListener("pointerdown",this.outside,!0)),this.open=!0,this.place(o,a),this.items()[t]?.focus()}place(t,i){let o=this.ownerDocument.defaultView,r=t.offsetWidth,a=t.offsetHeight;if(!o||!r)return;let n=o.innerWidth-r-4;if(h(this.submenu)){t.style.left=`${Math.round(Math.max(4,Math.min(i.right+2+r>o.innerWidth?i.left-r-2:i.right+2,Math.max(4,n))))}px`,t.style.top=`${Math.round(Math.max(4,Math.min(i.top,o.innerHeight-a-4)))}px`;return}let c=i.left>n?Math.max(4,i.right-r):i.left,f=i.bottom+2+a>o.innerHeight&&i.top-a-2>0?i.top-a-2:i.bottom+2;t.style.left=`${Math.round(Math.min(c,Math.max(4,n)))}px`,t.style.top=`${Math.round(f)}px`}hide(t){if(!this.open)return;let i=this.panel;if(i?.hasAttribute("popover"))try{i.hidePopover?.()}catch{}this.closed(),t&&this.renderRoot.querySelector(this.split?".caret":".main")?.focus()}closed(){for(let t of this.items())t instanceof Z&&t.hide(!1);this.outside&&this.ownerDocument.removeEventListener("pointerdown",this.outside,!0),this.outside=void 0,this.open=!1}onMain(){h(this.disabled)||this.split&&h(this.mainDisabled)||(this.command?this.fire("office-command",{command:this.command}):this.toggle())}onTriggerKey(t){(t.key==="ArrowDown"||h(this.submenu)&&t.key==="ArrowRight")&&!h(this.disabled)&&(t.preventDefault(),t.stopPropagation(),this.show(0))}onMenuKey(t){let i=this.items(),o=i.findIndex(a=>a===t.target||a.contains(t.target)),r=a=>{t.preventDefault(),t.stopPropagation(),i[(a+i.length)%i.length]?.focus()};t.key==="ArrowDown"?r(o+1):t.key==="ArrowUp"?r(o-1):t.key==="Home"?r(0):t.key==="End"?r(i.length-1):t.key==="Escape"||h(this.submenu)&&t.key==="ArrowLeft"?(t.preventDefault(),t.stopPropagation(),this.hide(!0)):t.key==="Tab"&&this.hide(!1)}willUpdate(){h(this.disabled)&&this.hide(!1)}render(){let{label:t,split:i,open:o}=this,r=h(this.iconOnly),a=h(this.disabled),n=this.getAttribute("title")??t,c=this.nativePopover;return s`
			<div class="wrap ${a?"disabled":""}">
				<button
					class="main"
					part="button"
					type="button"
					title=${n}
					aria-label=${g(r?t:void 0)}
					aria-keyshortcuts=${g(this.keyshortcuts||void 0)}
					aria-haspopup=${g(i?void 0:"menu")}
					role=${g(h(this.submenu)?"menuitem":void 0)}
					tabindex=${h(this.submenu)?-1:0}
					aria-expanded=${g(i?void 0:String(o))}
					?disabled=${a||i&&h(this.mainDisabled)}
					@click=${this.onMain}
					@keydown=${this.onTriggerKey}
					@pointerenter=${()=>h(this.submenu)&&this.show(-1)}
					>${A(this.icon)}<span class="text" ?hidden=${r}>${t}</span></button
				>
				<!-- Without a split command the caret is decoration on one control, not a second button. -->
				<button
					class="caret"
					part="caret"
					type="button"
					title=${i?`${t} options`:n}
					aria-label=${g(i?`${t} options`:void 0)}
					aria-hidden=${g(i?void 0:"true")}
					aria-haspopup="menu"
					aria-expanded=${String(o)}
					tabindex=${i?0:-1}
					?disabled=${a}
					@click=${()=>!a&&this.toggle()}
					@keydown=${this.onTriggerKey}
					>${A(h(this.submenu)?"chevronRight":"chevronDown","chevron")}</button
				>
			</div>
			<div
				class="panel"
				role="menu"
				popover=${g(c?"auto":void 0)}
				?hidden=${!c&&!o}
				@toggle=${f=>f.newState==="closed"&&this.closed()}
				@keydown=${this.onMenuKey}
			>
				<slot></slot>
			</div>
		`}},ri=k("office-ui-menu-button",()=>ft);var ai=`:host {
	display: inline-flex;
	align-items: center;
}
ul {
	display: flex;
	margin: 0;
	padding: 0;
	list-style: none;
}
li {
	margin-inline-start: calc(-1 * var(--office-space-1-5));
}
li:first-child {
	margin-inline-start: 0;
}
button,
.more {
	box-sizing: border-box;
	display: inline-grid;
	place-items: center;
	width: var(--office-target-size);
	height: var(--office-target-size);
	padding: 0;
	border-radius: 50%;
	border: var(--office-border-width-thick) solid var(--office-avatar-color);
	background: var(--office-surface);
	color: var(--office-foreground);
	font: 600 var(--office-font-size-xs) var(--office-font);
	cursor: pointer;
}
.more {
	cursor: default;
	border-color: var(--office-border);
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
	z-index: 1;
}
button[data-status='idle'] {
	opacity: 0.7;
}
button[data-status='away'] {
	opacity: 0.45;
	border-style: dashed;
}
@media (forced-colors: active) {
	button,
	.more {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	button:focus-visible {
		outline-color: Highlight;
	}
}
`;var ee=e=>{let t=e.trim().split(/\s+/).filter(Boolean);if(t.length===0)return"?";let i=[...t[0]??""][0]??"?",o=t.length>1?[...t[t.length-1]??""][0]??"":"";return(i+o).toUpperCase()},si=class extends S{static styles=$(ai);static properties={max:{type:String},label:{type:String}};people=[];constructor(){super(),this.max=null,this.label=null}get participants(){return this.people}set participants(e){this.people=[...e].sort((t,i)=>+!!i.self-+!!t.self),this.requestUpdate("participants")}get visible(){let e=Number(this.max??4);return Number.isFinite(e)&&e>=1?Math.floor(e):4}willUpdate(){this.setAttribute("role","group"),this.setAttribute("aria-label",this.label??`${this.people.length} collaborators`)}person(e){let t=e.status&&e.status!=="active"?`, ${e.status}`:"";return s`<li>
			<button
				type="button"
				data-id=${e.id}
				data-status=${e.status??"active"}
				style=${e.color?`--office-avatar-color:${e.color}`:""}
				aria-label="${e.name}${e.self?" (you)":""}${t}"
				title=${e.name}
				@click=${()=>this.fire("office-presence-select",{id:e.id})}
				>${ee(e.name)}</button
			>
		</li>`}render(){let e=this.people.slice(0,this.visible),t=this.people.length-e.length,i=this.people.slice(e.length).map(o=>o.name).join(", ");return s`<ul role="list">
			${e.map(o=>this.person(o))}
			${t>0?s`<li>
							<span class="more" title=${i} aria-label="${t} more: ${i}"
								>+${t}</span
							>
						</li>`:""}
		</ul>`}},xa=k("office-ui-presence",()=>si);var ni=`:host {
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	overflow-y: auto;
	max-height: 70%;
	pointer-events: none;
}
:host([hidden]) {
	display: none !important;
}
[hidden] {
	display: none !important;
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
.header,
.toast,
.overflow {
	pointer-events: auto;
}
.header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: 0 var(--office-space-1);
	color: var(--office-muted-foreground);
	font: 600 var(--office-font-size-xs)/1.4 var(--office-font);
}
.toast {
	box-sizing: border-box;
	display: flex;
	flex-wrap: wrap;
	align-items: flex-start;
	gap: var(--office-space-2);
	padding: var(--office-space-2) var(--office-space-2-5);
	margin-top: var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
	background: var(--office-popover);
	color: var(--office-foreground);
	box-shadow: var(--office-shadow-lg);
	font: var(--office-font-size-sm)/1.4 var(--office-font);
}
.toast svg {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	margin-top: var(--office-space-px);
}
.toast[data-severity='warning'] svg {
	color: var(--office-warning);
}
.toast[data-severity='info'] svg {
	color: var(--office-info);
}
.message {
	flex: 1;
	min-width: 0;
	margin: 0;
	overflow-wrap: anywhere;
}
/* Under the message, on its own row. */
details {
	flex-basis: 100%;
	min-width: 0;
	margin: 0 0 0 calc(var(--office-icon-size-md) + var(--office-space-2));
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}
summary {
	cursor: pointer;
	color: var(--office-foreground);
}
summary:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
details ul {
	max-height: 12em;
	overflow-y: auto;
	margin: var(--office-space-1) 0 0;
	padding-inline-start: var(--office-space-4);
}
.overflow {
	margin: var(--office-space-2) 0 0;
	text-align: center;
	color: var(--office-muted-foreground);
	font: var(--office-font-size-xs) var(--office-font);
}
button {
	box-sizing: border-box;
	flex: none;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	min-width: var(--office-control-height);
	min-height: var(--office-control-height);
	padding: var(--office-space-0) var(--office-space-1);
	border: 0;
	border-radius: var(--office-radius);
	background: transparent;
	color: var(--office-muted-foreground);
	font: inherit;
	cursor: pointer;
	touch-action: manipulation;
}
button:hover {
	background: var(--office-surface);
	color: var(--office-foreground);
}
.dismiss-all {
	font-weight: 500;
	text-decoration: underline;
	text-underline-offset: var(--office-space-0);
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
@media (pointer: coarse) {
	button {
		min-width: var(--office-target-size-touch);
		min-height: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	.toast {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	.toast svg,
	button {
		color: ButtonText;
	}
	button:hover {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
	button:focus-visible {
		outline-color: Highlight;
	}
}
`,li=5,ci=class extends S{static requestEvent="office-toasts-request";static testIdPrefix="office-toast";static styles=$(ni);model={toasts:[]};get state(){return this.model}set state(e){this.model=e,this.requestUpdate("state")}willUpdate(e){let{testIdPrefix:t}=this.constructor;this.setAttribute("data-testid",`${t}s`),this.toggleAttribute("hidden",this.model.toasts.length===0)}render(){let{requestEvent:e,testIdPrefix:t}=this.constructor,i=this.model,o=i.toasts.slice(0,li),r=(i.overflowCount??0)+i.toasts.length-o.length,a=i.labels??{};return s`
			<div>
				<div class="header">
					<span>${a.title??"Compatibility"}</span>
					<button
						type="button"
						class="dismiss-all"
						data-testid="${t}s-dismiss-all"
						@click=${()=>this.fire(e,{id:"dismissAll"})}
						>${a.dismissAll??"Dismiss all"}</button
					>
				</div>
				${o.map(n=>s`<div
							class="toast"
							role="status"
							data-testid=${t}
							data-code=${g(n.code)}
							data-severity=${n.severity}
						>
							${A(n.severity==="warning"?"warning":"info","icon")}
							<p class="message">${n.message}</p>
							<button
								type="button"
								data-testid="${t}-dismiss"
								aria-label=${a.dismiss??"Dismiss"}
								@click=${()=>this.fire(e,{id:"dismiss",toastId:n.id})}
								>${A("close","icon")}</button
							>
							${n.details?.length?s`<details data-testid="${t}-details">
											<summary>${a.details??"Details"}</summary>
											<ul>
												${n.details.map(c=>s`<li>${c}</li>`)}
											</ul>
										</details>`:""}
						</div>`)}
				${r>0?s`<p class="overflow">+${r}</p>`:""}
			</div>
		`}},Xa=k("office-ui-toasts",()=>ci),di=`:host {
	position: fixed;
	z-index: 1100;
	display: block;
}
:host([hidden]) {
	display: none !important;
}
.toolbar {
	box-sizing: border-box;
	display: flex;
	align-items: center;
	gap: var(--office-space-0);
	padding: var(--office-space-1);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-popover);
	box-shadow: var(--office-shadow-lg);
	font: var(--office-font-size-xs)/1.2 var(--office-font);
}
button {
	box-sizing: border-box;
	min-height: var(--office-control-height);
	padding: var(--office-space-1) var(--office-space-2);
	border: 0;
	border-radius: var(--office-radius);
	background: transparent;
	color: var(--office-foreground);
	font: inherit;
	white-space: nowrap;
	cursor: pointer;
	touch-action: manipulation;
}
button:hover {
	background: var(--office-surface);
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
@media (pointer: coarse) {
	button {
		min-height: var(--office-target-size-touch);
		min-width: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	.toolbar {
		border-color: CanvasText;
		background: Canvas;
	}
	button {
		color: ButtonText;
	}
	button:hover {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
	button:focus-visible {
		outline-color: Highlight;
	}
}
`,fi=class extends S{static requestEvent="office-paste-options-request";static dismissEvent="office-paste-options-dismiss";static testIdPrefix="office-paste-options";static styles=$(di);model={left:0,top:0,options:[]};get state(){return this.model}set state(e){this.model=e,this.requestUpdate("state")}disarm;dismiss(){this.fire(this.constructor.dismissEvent,void 0)}connectedCallback(){super.connectedCallback();let e=this.ownerDocument.defaultView;if(!e)return;let t=o=>{let r=this.renderRoot.querySelector(".toolbar");r&&o.composedPath().includes(r)&&(!(o instanceof KeyboardEvent)||o.key!=="Escape")||this.dismiss()},i=e.setTimeout(()=>{e.addEventListener("pointerdown",t,!0),e.addEventListener("keydown",t,!0)},0);this.disarm=()=>{e.clearTimeout(i),e.removeEventListener("pointerdown",t,!0),e.removeEventListener("keydown",t,!0)}}disconnectedCallback(){super.disconnectedCallback(),this.disarm?.(),this.disarm=void 0}choose(e){this.fire(this.constructor.requestEvent,{format:e.id}),this.dismiss()}willUpdate(){let{left:e,top:t}=this.model;this.hostWrite(()=>{this.style.left=`calc(${e}px + ${D("--office-space-1")})`,this.style.top=`calc(${t}px + ${D("--office-space-1")})`})}render(){return s`
			<div
				class="toolbar"
				role="toolbar"
				tabindex="-1"
				aria-label=${this.model.label??"Paste Options"}
				@mousedown=${e=>e.stopPropagation()}
			>
				${M(this.model.options,e=>e.id,e=>s`<button
							type="button"
							data-format=${e.id}
							title=${e.label}
							@click=${()=>this.choose(e)}
							>${e.label}</button
						>`)}
			</div>
		`}},Ja=k("office-ui-paste-options",()=>fi),hi=`:host {
	display: block;
	flex: none;
}
:host([hidden]) {
	display: none !important;
}
[hidden] {
	display: none !important;
}
svg {
	flex: none;
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
	color: var(--office-notice-accent);
}
.banner {
	box-sizing: border-box;
	display: flex;
	align-items: center;
	gap: var(--office-space-3);
	padding: var(--office-space-1-5) var(--office-space-4);
	border-bottom: var(--office-border-width) solid var(--office-notice-border);
	background: var(--office-notice-background);
	color: var(--office-notice-foreground);
	font: var(--office-font-size-sm)/1.4 var(--office-font);
}
.text {
	flex: 1 1 auto;
	min-width: 0;
	margin: 0;
}
.form {
	display: flex;
	flex: none;
	align-items: center;
	gap: var(--office-space-2);
}
.sr-only {
	position: absolute;
	width: var(--office-space-px);
	height: var(--office-space-px);
	margin: calc(-1 * var(--office-space-px));
	padding: 0;
	overflow: hidden;
	clip: rect(0, 0, 0, 0);
	white-space: nowrap;
	border: 0;
}
button,
input {
	font: inherit;
}
button {
	box-sizing: border-box;
	flex: none;
	min-height: var(--office-control-height);
	padding: var(--office-space-1) var(--office-space-3);
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
	background: transparent;
	color: inherit;
	font-weight: 500;
	cursor: pointer;
	touch-action: manipulation;
}
button.primary {
	border-color: color-mix(in srgb, var(--office-notice-accent) 50%, transparent);
}
button:hover {
	background: color-mix(in srgb, var(--office-notice-accent) 15%, transparent);
}
button:disabled {
	opacity: 0.6;
	cursor: not-allowed;
}
button:focus-visible,
input:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
input {
	box-sizing: border-box;
	min-height: var(--office-control-height);
	padding: var(--office-space-1) var(--office-space-2);
	border: var(--office-border-width) solid
		color-mix(in srgb, var(--office-notice-accent) 40%, transparent);
	border-radius: var(--office-radius);
	background: var(--office-background);
	color: var(--office-foreground);
}
.error {
	flex: none;
	color: var(--office-danger);
}
@media (pointer: coarse) {
	button,
	input {
		min-height: var(--office-target-size-touch);
		min-width: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	.banner {
		border-bottom-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	svg,
	.error {
		color: CanvasText;
	}
	button,
	input {
		border-color: ButtonText;
		color: ButtonText;
		background: ButtonFace;
	}
	button:focus-visible,
	input:focus-visible {
		outline-color: Highlight;
	}
}
`,ui=class extends S{static requestEvent="office-read-only-request";static testIdPrefix="office-readonly";static styles=$(hi);model={kind:null,message:""};get state(){return this.model}set state(e){this.model=e,this.requestUpdate("state")}promptWasOpen=!1;send(e){this.fire(this.constructor.requestEvent,e)}get input(){return this.renderRoot.querySelector("input")}onSubmit(e){e.preventDefault(),this.send({id:"submitPassword",password:this.input?.value??""})}willUpdate(){let{testIdPrefix:e}=this.constructor;this.setAttribute("data-testid",`${e}-banner`),this.model.kind?this.setAttribute("data-kind",this.model.kind):this.removeAttribute("data-kind")}updated(e){let t=this.model.passwordPromptOpen===!0;t&&!this.promptWasOpen?this.input?.focus():!t&&this.promptWasOpen&&this.input&&(this.input.value=""),this.promptWasOpen=t}render(){let{testIdPrefix:e}=this.constructor,t=this.model,i=t.labels??{},o=t.passwordPromptOpen===!0,r=t.passwordError??null;return s`
			<div class="banner" role="status" part="banner">
				${A("lock","icon")}
				<p class="text"
					><strong>${i.title??"Read-only recommended"}</strong>: <span>${t.message}</span></p
				>
				<button
					type="button"
					class="primary"
					data-testid="${e}-edit-anyway"
					?hidden=${o}
					@click=${()=>this.send({id:"editAnyway"})}
					>${i.editAnyway??"Edit anyway"}</button
				>
				<button
					type="button"
					data-testid="${e}-dismiss"
					?hidden=${o}
					@click=${()=>this.send({id:"dismiss"})}
					>${i.dismiss??"Dismiss"}</button
				>
				<form
					class="form"
					data-testid="${e}-password-form"
					?hidden=${!o}
					@submit=${this.onSubmit}
				>
					<label class="sr-only" for="password">${i.passwordLabel??"Password"}</label>
					<input
						id="password"
						type="password"
						autocomplete="off"
						data-testid="${e}-password-input"
						placeholder=${i.passwordPlaceholder??"Password"}
						aria-invalid=${String(r!==null)}
						aria-describedby=${g(r?"error":void 0)}
						?disabled=${t.checkingPassword===!0}
					/>
					<button
						type="submit"
						class="primary"
						data-testid="${e}-unlock"
						?disabled=${t.checkingPassword===!0}
						>${i.unlock??"Unlock"}</button
					>
					<button
						type="button"
						data-testid="${e}-password-cancel"
						@click=${()=>this.send({id:"cancelPassword"})}
						>${i.cancel??"Cancel"}</button
					>
					<span
						class="error"
						id="error"
						role="alert"
						data-testid="${e}-password-error"
						?hidden=${r===null}
						>${r??""}</span
					>
				</form>
			</div>
		`}},Qa=k("office-ui-read-only-banner",()=>ui),pi=`:host {
	display: inline-flex;
	flex: none;
	min-width: 0;
	--signature-accent: var(--office-warning);
}
:host([variant='notice']),
:host([variant='panel']) {
	display: block;
}
:host([data-state='verified']) {
	--signature-accent: var(--office-accent);
}
:host([data-state='invalid']) {
	--signature-accent: var(--office-danger);
}
:host([data-state='unsupported']) {
	--signature-accent: var(--office-muted-foreground);
}
:host([hidden]) {
	display: none !important;
}
.icon {
	flex: none;
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
	color: var(--signature-accent);
}
p,
h3,
ul {
	margin: 0;
}
button {
	box-sizing: border-box;
	font: inherit;
	color: inherit;
	cursor: pointer;
	touch-action: manipulation;
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
.badge {
	display: inline-flex;
	align-items: center;
	gap: var(--office-space-1);
	min-height: var(--office-target-size);
	padding: 0 var(--office-space-1);
	border: 0;
	border-radius: var(--office-radius-sm);
	background: transparent;
	white-space: nowrap;
}
button.badge:hover {
	background: var(--office-background);
}
/* Read by assistive technology only: the heading the interactive badge carries as its name. */
.hidden-text {
	position: absolute;
	width: var(--office-space-px);
	height: var(--office-space-px);
	overflow: hidden;
	clip-path: inset(50%);
	white-space: nowrap;
}
.notice {
	box-sizing: border-box;
	display: flex;
	align-items: center;
	gap: var(--office-space-3);
	padding: var(--office-space-1-5) var(--office-space-4);
	border-bottom: var(--office-border-width) solid var(--office-notice-border);
	background: var(--office-notice-background);
	color: var(--office-notice-foreground);
	font: var(--office-font-size-sm)/1.4 var(--office-font);
}
.notice .text {
	flex: 1 1 auto;
	min-width: 0;
}
.notice button {
	flex: none;
	min-height: var(--office-control-height);
	padding: var(--office-space-1) var(--office-space-3);
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
	background: transparent;
	font-weight: 500;
}
.notice .view {
	border-color: color-mix(in srgb, var(--office-notice-accent) 50%, transparent);
}
.notice .dismiss {
	padding: var(--office-space-1);
}
.notice .dismiss .icon {
	color: inherit;
}
.notice button:hover {
	background: color-mix(in srgb, var(--office-notice-accent) 15%, transparent);
}
.panel {
	display: grid;
	gap: var(--office-space-2);
	font: var(--office-font-size-sm)/1.4 var(--office-font);
	color: var(--office-foreground);
}
.heading {
	font-size: var(--office-font-size-md);
	font-weight: 600;
}
.state {
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
}
.description,
.removed,
.caption {
	color: var(--office-muted-foreground);
}
.entries {
	display: grid;
	gap: var(--office-space-2);
	padding: 0;
	list-style: none;
}
.entry {
	display: flex;
	align-items: flex-start;
	gap: var(--office-space-2);
	padding: var(--office-space-2);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
}
.entry-state {
	font-weight: 600;
}
@media (pointer: coarse) {
	.badge,
	.notice button {
		min-height: var(--office-target-size-touch);
		min-width: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	.notice {
		border-bottom-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	.icon {
		color: CanvasText;
	}
	.description,
	.removed,
	.caption {
		color: CanvasText;
	}
	.entry {
		border-color: CanvasText;
	}
	button {
		color: ButtonText;
	}
	button:focus-visible {
		outline-color: Highlight;
	}
}
`,bi="M6 7.5a4 4 0 1 0 8 0 4 4 0 1 0-8 0M7.6 10.8 6.5 17l3.5-2 3.5 2-1.1-6.2",vi=(e,t)=>{let i=e?Date.parse(e):Number.NaN;if(Number.isFinite(i))try{return new Intl.DateTimeFormat(t,{dateStyle:"medium",timeStyle:"short"}).format(i)}catch{return new Date(i).toISOString()}},gi=class extends S{static activateEvent="office-signature-activate";static dismissEvent="office-signature-dismiss";static styles=$(pi);static properties={summary:{attribute:!1},locale:{type:String},variant:{type:String,reflect:!0},noActivate:{attribute:"no-activate",...x}};constructor(){super(),Be("signature")||Ne("signature",bi),this.summary=void 0,this.locale="en",this.variant="badge",this.noActivate=!1}willUpdate(){let e=this.summary?.state??"unsigned";this.setAttribute("data-state",e),this.toggleAttribute("hidden",e==="unsigned")}send(e){this.fire(this.constructor[e],{state:this.summary?.state??"unsigned"})}entry(e){let t=ae(this.locale),i=Ie.signerDisplayName(e.signer),o=vi(e.signingTime,this.locale),r=se(e.state,this.locale);return s`<li class="entry" data-state=${e.state}
			>${A("signature","icon")}<div
				><p class="entry-state">${r?.label??""}</p>${i?s`<p
								><span class="caption">${t.signer}</span>
								<span class="signer">${i}</span></p
							>`:b}${o?s`<p><span class="caption">${t.signedAt}</span> <span>${o}</span></p>`:b}</div
			></li
		>`}render(){let e=this.summary,t=e?se(e.state,this.locale):void 0;if(!e||!t)return b;let i=ae(this.locale);return this.variant==="notice"?s`<div class="notice" role="status" part="notice"
				>${A("signature","icon")}<p class="text"
					><strong class="label">${t.label}</strong>
					<span class="description">${t.description} ${i.removedOnSave}</span></p
				>${this.noActivate?b:s`<button type="button" class="view" @click=${()=>this.send("activateEvent")}
								>${i.view}</button
							>`}<button
					type="button"
					class="dismiss"
					title=${i.dismiss}
					aria-label=${i.dismiss}
					@click=${()=>this.send("dismissEvent")}
					>${A("close","icon")}</button
				></div
			>`:this.variant==="panel"?s`<section class="panel" part="panel" aria-label=${i.heading}
				><h3 class="heading">${i.heading}</h3
				><p class="state"
					>${A("signature","icon")}<strong class="label">${t.label}</strong></p
				><p class="description">${t.description}</p>${e.signatures.length?s`<ul class="entries"
								>${e.signatures.map(o=>this.entry(o))}</ul
							>`:b}<p class="removed">${i.removedOnSave}</p></section
			>`:this.noActivate?s`<span class="badge" part="badge" title=${t.description}
				>${A("signature","icon")}<span class="hidden-text">${i.heading}: </span
				><span class="label">${t.label}</span></span
			>`:s`<button
			type="button"
			class="badge"
			part="badge"
			title=${t.description}
			aria-label=${`${i.heading}: ${t.label}`}
			@click=${()=>this.send("activateEvent")}
			>${A("signature","icon")}<span class="label">${t.label}</span></button
		>`}},Za=k("office-ui-signature-status",()=>gi),mi=`:host {
	display: block;
	flex: none;
}
:host([hidden]) {
	display: none !important;
}
svg {
	flex: none;
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
.icon {
	color: var(--office-notice-accent);
}
.bar {
	box-sizing: border-box;
	display: flex;
	align-items: center;
	gap: var(--office-space-3);
	padding: var(--office-space-1-5) var(--office-space-4);
	border-bottom: var(--office-border-width) solid var(--office-notice-border);
	background: var(--office-notice-background);
	color: var(--office-notice-foreground);
	font: var(--office-font-size-sm)/1.4 var(--office-font);
}
:host([data-kind='risk']) .bar {
	border-bottom-color: color-mix(in srgb, var(--office-danger) 40%, transparent);
	background: color-mix(in srgb, var(--office-danger) 12%, var(--office-background));
	color: var(--office-foreground);
}
:host([data-kind='risk']) .icon {
	color: var(--office-danger);
}
.text {
	flex: 1 1 auto;
	min-width: 0;
	margin: 0;
	display: flex;
	flex-wrap: wrap;
	column-gap: var(--office-space-3);
}
button {
	box-sizing: border-box;
	flex: none;
	min-height: var(--office-control-height);
	padding: var(--office-space-1) var(--office-space-3);
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
	background: transparent;
	color: inherit;
	font: inherit;
	font-weight: 500;
	cursor: pointer;
	touch-action: manipulation;
}
button.action {
	border-color: color-mix(in srgb, var(--office-notice-accent) 50%, transparent);
	background: var(--office-background);
	color: var(--office-foreground);
}
button.close {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	padding: var(--office-space-1);
	min-width: var(--office-control-height);
}
button:hover {
	background: color-mix(in srgb, var(--office-notice-accent) 15%, transparent);
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
/* A phone: the message and the close button on the first row, the actions on a row of their own. */
@media (max-width: 36rem) {
	.bar {
		flex-wrap: wrap;
		row-gap: var(--office-space-2);
	}
	.text {
		flex: 1 1
			calc(
				100% - var(--office-icon-size-md) - var(--office-target-size-touch) - 2 *
					var(--office-space-3)
			);
	}
	button.close {
		order: 1;
	}
	::slotted(*),
	button.action {
		order: 2;
	}
}
@media (pointer: coarse) {
	button {
		min-height: var(--office-target-size-touch);
		min-width: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	.bar {
		border-bottom-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	.icon {
		color: CanvasText;
	}
	button {
		border-color: ButtonText;
		color: ButtonText;
		background: ButtonFace;
	}
	button:focus-visible {
		outline-color: Highlight;
	}
}
`,wi=class extends S{static requestEvent="office-message-bar-request";static testIdPrefix="office-message-bar";static styles=$(mi);model={kind:"info",title:"",message:""};get state(){return this.model}set state(e){this.model=e,this.requestUpdate("state")}send(e){this.fire(this.constructor.requestEvent,e)}willUpdate(){let{testIdPrefix:e}=this.constructor;this.setAttribute("data-testid",`${e}-bar`),this.setAttribute("data-kind",this.model.kind)}render(){let{testIdPrefix:e}=this.constructor,t=this.model;return s`
			<div class="bar" role="status" part="bar">
				${A(t.kind==="info"?"help":"shield","icon")}
				<p class="text"
					>${t.title?s`<strong>${t.title}</strong>`:""}<span>${t.message}</span></p
				><slot></slot>
				${t.actionLabel?s`<button
								type="button"
								class="action"
								data-testid="${e}-action"
								@click=${()=>this.send({id:"action"})}
								>${t.actionLabel}</button
							>`:""}
				<button
					type="button"
					class="close"
					data-testid="${e}-close"
					aria-label=${t.closeLabel??"Close"}
					title=${t.closeLabel??"Close"}
					@click=${()=>this.send({id:"close"})}
					>${A("close","close-icon")}</button
				>
			</div>
		`}},es=k("office-ui-message-bar",()=>wi),yi=`:host {
	display: block;
}
label {
	display: flex;
	align-items: center;
	gap: var(--office-space-1);
	min-height: var(--office-ribbon-row-height);
	padding: 0 var(--office-space-1);
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size-sm);
	white-space: nowrap;
	cursor: pointer;
}
:host([disabled]) label {
	color: var(--office-muted-foreground);
	cursor: not-allowed;
}

@media (pointer: coarse), (max-width: 767px) {
	label {
		min-height: var(--office-target-size-touch);
		font-size: var(--office-font-size-sm);
	}
}
`,xi=class extends S{static requestEvent="office-toggle";static idAttribute="command";static detailKey="command";static checkboxTag="office-ui-checkbox";static styles=$(yi);static properties={label:{type:String},checked:x,disabled:x};static get observedAttributes(){return[...super.observedAttributes,"title","aria-description"]}constructor(){super(),this.label="",this.checked=!1,this.disabled=!1}attributeChangedCallback(e,t,i){super.attributeChangedCallback(e,t,i),(e==="title"||e==="aria-description")&&this.requestUpdate()}onLabelClick(e){e.preventDefault();let t=this.renderRoot.querySelector('[part="checkbox"]');e.target!==t&&t?.click()}onChange(e){e.stopPropagation();let t=e.target,i=t.checked;t.checked=h(this.checked);let{requestEvent:o,idAttribute:r,detailKey:a}=this.constructor,n=this.getAttribute(r);!h(this.disabled)&&n&&this.fire(o,{[a]:n,checked:i})}render(){let e=this.constructor.checkboxTag,t=I(e);return F`
			<label @click=${this.onLabelClick}>
				<${t}
					part="checkbox"
					aria-label=${this.label}
					aria-description=${this.getAttribute("aria-description")??b}
					title=${this.getAttribute("title")??this.label}
					?checked=${h(this.checked)}
					?disabled=${h(this.disabled)}
					@input=${i=>i.stopPropagation()}
					@change=${this.onChange}
				></${t}
				>${this.label}</label
			>
		`}},ts=k("office-ui-ribbon-toggle",()=>xi,[We]),ki=`/* Tokens: --office-field-*. */
:host {
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
	box-sizing: border-box;
	width: 100%;
	height: var(--office-field-height-lg);
	padding: 0 var(--office-space-3);
	border: var(--office-border-width) solid var(--office-field-border);
	border-radius: var(--office-field-radius);
	background: var(--office-field-background);
	color: var(--office-field-placeholder);
	font: inherit;
}
:host(:focus-within) {
	border-color: var(--office-field-border-focus);
	/* A recoloured hairline border is not an indicator: against the border it replaces it stays
	   under 3:1 (WCAG 1.4.11). The box takes the shared ring, inset so it keeps its footprint. */
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
:host([variant='titlebar']) {
	height: var(--office-field-height);
	gap: var(--office-space-1-5);
	padding-inline: var(--office-space-3-5);
	border-color: var(--office-field-border);
	border-radius: var(--office-radius-md);
	background: var(--office-background);
}
:host([variant='titlebar']:focus-within) {
	border-color: var(--office-field-border-focus);
	color: var(--office-foreground);
}
:host([disabled]) {
	opacity: 0.5;
	cursor: not-allowed;
}
svg {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	flex: none;
}
:host([variant='titlebar']) svg {
	width: var(--office-icon-size);
	height: var(--office-icon-size);
}
input {
	min-width: 0;
	width: 100%;
	height: 100%;
	flex: 1;
	padding: 0;
	border: 0;
	outline: 0;
	background: transparent;
	color: var(--office-field-foreground);
	font: inherit;
	font-size: var(--office-font-size);
}
:host([variant='titlebar']) input {
	font-size: var(--office-font-size-xs);
	color: var(--office-foreground);
}
input::placeholder {
	color: var(--office-field-placeholder);
	opacity: 0.8;
}
input::-webkit-search-cancel-button {
	display: none;
}

@media (forced-colors: active) {
	:host {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	:host(:focus-within) {
		outline: var(--office-focus-width) solid Highlight;
		outline-offset: var(--office-focus-offset);
	}
	input {
		color: CanvasText;
	}
}
`,$i=class extends S{static shadowRootOptions={..._.shadowRootOptions,delegatesFocus:!0};static styles=$(ki);static properties={value:{type:String},placeholder:{type:String,reflect:!0},disabled:x,variant:{type:String,reflect:!0}};static get observedAttributes(){return[...super.observedAttributes,"aria-label"]}constructor(){super(),this.value="",this.placeholder=null,this.disabled=!1,this.variant=""}attributeChangedCallback(e,t,i){super.attributeChangedCallback(e,t,i),e==="aria-label"&&this.requestUpdate()}get input(){return this.renderRoot.querySelector("input")}focus(e){this.input?.focus(e)}select(){this.input?.select()}onInput(e){e.stopPropagation(),this.value=e.target.value,this.dispatchEvent(new Event("input",{bubbles:!0,composed:!0}))}onChange(e){e.stopPropagation(),this.dispatchEvent(new Event("change",{bubbles:!0,composed:!0}))}render(){return s`
			<svg
				part="icon"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				aria-hidden="true"
			>
				<circle cx="11" cy="11" r="8"></circle>
				<path d="m21 21-4.35-4.35"></path>
			</svg>
			<input
				part="input"
				type="search"
				placeholder=${this.placeholder??""}
				aria-label=${this.getAttribute("aria-label")??this.placeholder??""}
				.value=${this.value}
				?disabled=${h(this.disabled)}
				@input=${this.onInput}
				@change=${this.onChange}
			/>
		`}},zt=k("office-ui-search",()=>$i),Si=`:host {
	position: absolute;
	inset: 0;
	z-index: 30;
	display: none;
	min-width: 0;
	background: var(--office-background);
	color: var(--office-foreground);
	font-family: var(--office-font);
}
:host([open]) {
	display: block;
}
.frame {
	display: flex;
	height: 100%;
	min-width: 0;
}
nav {
	display: flex;
	flex: 0 0 var(--office-backstage-nav-width);
	flex-direction: column;
	padding: var(--office-space-3) 0;
	overflow: auto;
	background: var(--office-backstage-nav-background);
	color: var(--office-backstage-nav-foreground);
}
nav button {
	border: 0;
	border-radius: 0;
	background: transparent;
	color: inherit;
	font: inherit;
	text-align: start;
	cursor: pointer;
}
.back {
	width: var(--office-backstage-back-size);
	min-height: var(--office-backstage-back-size);
	margin: 0 0 var(--office-space-3) var(--office-space-4);
	padding: 0;
	border: calc(var(--office-border-width-thick) * 0.75) solid currentColor;
	border-radius: 50%;
	font-size: var(--office-font-size-xl);
	text-align: center;
}
.item {
	min-height: var(--office-backstage-item-height);
	padding: var(--office-space-1-5) var(--office-space-6);
	font-size: var(--office-font-size-md);
}
.item:hover:enabled,
.item[aria-current='page'] {
	background: var(--office-backstage-item-hover);
}
.item:disabled {
	opacity: 0.55;
	cursor: default;
}
nav button:focus-visible {
	outline: var(--office-focus-width) solid currentColor;
	outline-offset: calc(-1 * var(--office-focus-width));
}
.items {
	display: flex;
	flex-direction: column;
}
.footer {
	display: flex;
	flex-direction: column;
	margin-top: auto;
	padding-top: var(--office-space-4);
}
.body {
	flex: 1;
	min-width: 0;
	overflow: auto;
	padding: var(--office-backstage-padding);
}
@media (max-width: 760px) {
	.frame {
		flex-direction: column;
	}
	nav {
		flex: none;
		flex-direction: row;
		flex-wrap: wrap;
		padding: var(--office-space-1-5);
	}
	.back {
		margin: var(--office-space-1);
	}
	.item {
		min-height: var(--office-target-size-touch);
		padding: var(--office-space-1-5) var(--office-space-3);
	}
	.items,
	.footer {
		flex-direction: row;
		flex-wrap: wrap;
		margin-top: 0;
		padding-top: 0;
	}
	.body {
		padding: var(--office-space-4);
	}
}
@media (forced-colors: active) {
	nav {
		border-inline-end: var(--office-border-width) solid CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	.item:hover:enabled,
	.item[aria-current='page'] {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
}
`,zi=class extends S{static styles=$(Si);static properties={open:x,items:{attribute:!1},label:{type:String},backLabel:{attribute:"back-label",type:String},selected:{type:String,noAccessor:!0}};picked=null;constructor(){super(),this.open=!1,this.items=[],this.label=null,this.backLabel=null,this.addEventListener("keydown",e=>{if(h(this.open)){if(e.key==="Tab")return this.trapTab(e);e.key==="Escape"&&(e.preventDefault(),e.stopPropagation(),this.requestClose("escape"))}})}tabStops(){let e=[...this.renderRoot.querySelectorAll("button:not([disabled])")],t=[...this.children].filter(i=>i instanceof HTMLElement&&!i.hidden).flatMap(i=>[...i.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')]).filter(i=>!i.disabled);return[...e,...t].filter(i=>i.getClientRects().length>0)}trapTab(e){let t=this.tabStops();if(t.length===0)return;let i=this.getRootNode(),o=this.shadowRoot?.activeElement??i.activeElement,r=t.findIndex(n=>n===o||n.contains(o)),a=t.length-1;(e.shiftKey?r>0:r<a)||(e.preventDefault(),t[e.shiftKey?a:0]?.focus())}get selected(){return this.picked??""}set selected(e){this.picked=e,this.reflectAttribute("selected",e,{}),this.requestUpdate("selected")}show(e=this.selected||this.items.find(t=>this.page(t.id))?.id||""){this.open=!0,e&&(this.selected=e),this.button(this.selected)?.focus()}close(){h(this.open)&&(this.open=!1,this.fire("office-backstage-close",{reason:"api"}))}page(e){return[...this.children].find(t=>t instanceof HTMLElement&&t.dataset.backstagePage===e)}button(e){return[...this.renderRoot.querySelectorAll("[data-backstage-item]")].find(t=>t.dataset.backstageItem===e)??null}choose(e){this.fire("office-backstage-select",{id:e},!0)&&this.page(e)&&(this.selected=e)}requestClose(e){this.fire("office-backstage-close",{reason:e},!0)&&(this.open=!1)}onNavClick(e){let t=e.target.closest?.("[data-backstage-item]");t&&!t.disabled&&this.choose(t.dataset.backstageItem)}syncPages(){for(let e of this.children)e instanceof HTMLElement&&e.dataset.backstagePage!==void 0&&(e.hidden=e.dataset.backstagePage!==this.selected)}updated(){this.syncPages()}item(e){return s`<button
			type="button"
			class="item"
			data-backstage-item=${e.id}
			title=${g(e.title||void 0)}
			aria-current=${g(e.id===this.selected?"page":void 0)}
			?disabled=${!!e.disabled}
			>${e.label}</button
		>`}render(){let e=this.label??"File",t=this.backLabel??"Back";return s`
			<div class="frame" role="dialog" aria-modal="true" aria-label=${e}>
				<nav part="nav" aria-label=${e} @click=${this.onNavClick}>
					<button
						type="button"
						class="back"
						data-backstage="back"
						aria-label=${t}
						title="${t} (Esc)"
						@click=${()=>this.requestClose("back")}
						>←</button
					>
					<div class="items"
						>${this.items.filter(i=>i.group!=="footer").map(i=>this.item(i))}</div
					>
					<div class="footer"
						>${this.items.filter(i=>i.group==="footer").map(i=>this.item(i))}</div
					>
				</nav>
				<div class="body" part="body"><slot @slotchange=${this.syncPages}></slot></div>
			</div>
		`}},is=k("office-ui-backstage",()=>zi),Ai={signInHeading:"Sign in to {provider}",signInText:"Sign in to open and save your files in {provider}.",signIn:"Sign in",signOut:"Sign out",providers:"Places",recent:"Recent",myFiles:"My files",location:"Location",searchPlaceholder:"Search files",openLink:"Open from a link",openLinkPlaceholder:"Paste a sharing link",openLinkButton:"Open",files:"Files",name:"Name",modified:"Modified",size:"Size",loadMore:"Load more",loading:"Loading",empty:"There are no files here.",emptySearch:"No files match your search.",unsupported:"This file cannot be opened here",opening:"Opening {name}",openingPercent:"Opening {name} ({percent}%)",cancel:"Cancel",folder:"Folder",failed:"Something went wrong."};function re(e,t){return e.replace(/\{(\w+)\}/g,(i,o)=>t[o]??i)}var Ci={docx:"W",xlsx:"X",pptx:"P",vsdx:"V"};function Ei(e){return e.type==="folder"?"":e.kind?Ci[e.kind]:"\u2022"}function Ti(e){if(e===void 0)return"";if(e<1024)return`${e} B`;let t=["KB","MB","GB","TB"],i=e/1024,o=0;for(;i>=1024&&o<t.length-1;)i/=1024,o++;return`${i>=10?Math.round(i):Math.round(i*10)/10} ${t[o]}`}function Li(e,t){if(e===void 0)return"";try{return new Intl.DateTimeFormat(t,{dateStyle:"medium"}).format(e)}catch{return new Date(e).toISOString().slice(0,10)}}function te(e,t){return e instanceof Error&&e.message?e.message:t}var Di=`/* Tokens: --office-* (backstage look). */
:host {
	display: block;
	min-width: 0;
	color: var(--office-foreground);
	font-family: var(--office-font);
	font-size: var(--office-font-size-md);
}
h2 {
	margin: 0 0 var(--office-space-3);
	font-size: var(--office-font-size-xl);
	font-weight: var(--office-font-weight-medium);
}
p {
	margin: 0 0 var(--office-space-3);
	color: var(--office-muted-foreground);
}
button {
	min-height: var(--office-control-height-lg);
	padding: 0 var(--office-space-3);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius);
	background: var(--office-background);
	color: inherit;
	font: inherit;
	cursor: pointer;
}
button:hover:enabled {
	background: var(--office-surface);
}
button.primary {
	border-color: var(--office-accent);
	background: var(--office-accent);
	color: var(--office-accent-foreground);
}
button.primary:hover:enabled {
	background: var(--office-accent-hover);
}
button:disabled {
	opacity: 0.55;
	cursor: default;
}
button:focus-visible,
[role='option']:focus-visible,
input:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
.signin {
	max-width: 36em;
	padding: var(--office-space-6) 0;
}
.bar {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--office-space-2);
	margin-bottom: var(--office-space-3);
}
.bar .grow {
	flex: 1;
	min-width: 0;
}
.account {
	color: var(--office-muted-foreground);
}
.tabs {
	display: flex;
	flex-wrap: wrap;
	gap: var(--office-space-1);
}
.tabs button {
	border-color: transparent;
	background: transparent;
}
.tabs button[aria-pressed='true'] {
	border-bottom: var(--office-border-width-thick) solid var(--office-accent);
	border-radius: 0;
	font-weight: var(--office-font-weight-bold);
}
office-ui-search {
	flex: 1 1 12em;
	max-width: 24em;
}
.link {
	display: flex;
	gap: var(--office-space-2);
	flex: 1 1 16em;
	max-width: 32em;
}
.link input {
	flex: 1;
	min-width: 0;
	min-height: var(--office-control-height-lg);
	padding: 0 var(--office-space-2);
	border: var(--office-border-width) solid var(--office-field-border);
	border-radius: var(--office-radius);
	background: var(--office-field-background);
	color: inherit;
	font: inherit;
}
nav ol {
	display: flex;
	flex-wrap: wrap;
	gap: var(--office-space-1);
	margin: 0 0 var(--office-space-2);
	padding: 0;
	list-style: none;
}
nav li + li::before {
	content: '/';
	margin-inline-end: var(--office-space-1);
	color: var(--office-muted-foreground);
}
nav button {
	min-height: var(--office-control-height);
	padding: 0 var(--office-space-1);
	border: 0;
	background: transparent;
}
nav button[aria-current='page'] {
	font-weight: var(--office-font-weight-bold);
}
.head,
.row {
	display: grid;
	grid-template-columns: minmax(0, 1fr) 9em 6em;
	gap: var(--office-space-3);
	align-items: center;
	padding: 0 var(--office-space-3);
}
.head {
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-sm);
	border-bottom: var(--office-border-width) solid var(--office-border);
}
ul {
	margin: 0;
	padding: 0;
	list-style: none;
}
.row {
	min-height: var(--office-target-size);
	border-bottom: var(--office-border-width) solid var(--office-border);
	cursor: pointer;
}
.row:hover,
.row[aria-selected='true'] {
	background: var(--office-surface);
}
.row[aria-disabled='true'] {
	opacity: 0.5;
	cursor: default;
}
.row[aria-busy='true'] {
	background: var(--office-selected);
}
.name {
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
	min-width: 0;
}
.title {
	min-width: 0;
}
.title b {
	display: block;
	overflow: hidden;
	font-weight: var(--office-font-weight-medium);
	text-overflow: ellipsis;
	white-space: nowrap;
}
.title small {
	display: block;
	overflow: hidden;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-sm);
	text-overflow: ellipsis;
	white-space: nowrap;
}
.icon {
	display: inline-flex;
	flex: none;
	align-items: center;
	justify-content: center;
	width: var(--office-icon-size-lg);
	height: var(--office-icon-size-lg);
	border-radius: var(--office-radius-sm);
	background: var(--office-accent);
	color: var(--office-accent-foreground);
	font-size: var(--office-font-size-xs);
	font-weight: var(--office-font-weight-bold);
}
.icon.docx {
	background: var(--office-word-brand);
	color: var(--office-app-brand-foreground);
}
.icon.xlsx {
	background: var(--office-excel-brand);
	color: var(--office-app-brand-foreground);
}
.icon.pptx {
	background: var(--office-powerpoint-brand);
	color: var(--office-app-brand-foreground);
}
.icon.vsdx {
	background: var(--office-visio-brand);
	color: var(--office-app-brand-foreground);
}
.icon.folder {
	background: var(--office-warning);
	color: var(--office-warning-foreground);
}
.icon.other {
	background: var(--office-muted-foreground);
	color: var(--office-background);
}
.cell {
	overflow: hidden;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-sm);
	text-overflow: ellipsis;
	white-space: nowrap;
}
.status {
	display: flex;
	align-items: center;
	gap: var(--office-space-3);
	margin-top: var(--office-space-3);
}
.error {
	margin-top: var(--office-space-3);
	padding: var(--office-space-2) var(--office-space-3);
	border: var(--office-border-width) solid var(--office-danger);
	border-radius: var(--office-radius);
	color: var(--office-danger);
}
.error:empty {
	display: none;
}
.empty {
	padding: var(--office-space-6) var(--office-space-3);
	color: var(--office-muted-foreground);
}
.skeleton {
	height: var(--office-target-size);
	margin-top: var(--office-space-1);
	border-radius: var(--office-radius);
	background: var(--office-surface);
	animation: pulse 1.2s ease-in-out infinite;
}
@keyframes pulse {
	50% {
		opacity: 0.5;
	}
}
.more {
	margin-top: var(--office-space-3);
}
@media (max-width: 600px) {
	.head {
		display: none;
	}
	.row {
		grid-template-columns: minmax(0, 1fr) auto;
		min-height: var(--office-target-size-touch);
	}
	.row .size {
		display: none;
	}
	.link input {
		font-size: var(--office-font-size-touch);
	}
}
@media (prefers-reduced-motion: reduce) {
	.skeleton {
		animation: none;
	}
}
@media (forced-colors: active) {
	.row[aria-selected='true'] {
		outline: var(--office-focus-width) solid Highlight;
	}
}

/* See theme.ts. */
@media (forced-colors: active) {
	button.primary,
	.icon {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`;function Oi(e,t,i){let{text:o}=e,r=e.accepted(t),a=e.opening===t.id,n=t.type==="file"&&(!r||e.opening!==void 0&&!a),c=e.view==="files"?void 0:t.location;return s`<li
		class="row"
		role="option"
		data-index=${i}
		data-entry=${t.id}
		tabindex=${i===e.focusIndex?0:-1}
		aria-selected=${i===e.focusIndex?"true":"false"}
		aria-disabled=${n?"true":"false"}
		aria-busy=${a?"true":"false"}
		title=${g(t.type==="file"&&!r?o.unsupported:void 0)}
		@click=${()=>e.select(i,t)}
		><span class="name"
			><span
				class="icon ${t.type==="folder"?"folder":t.kind??"other"}"
				aria-hidden="true"
				>${Ei(t)}</span
			><span class="title"
				><b>${t.name}</b>${c?s`<small>${c}</small>`:b}</span
			></span
		><span class="cell">${Li(t.modified,e.locale)}</span
		><span class="cell size">${t.type==="folder"?"":Ti(t.size)}</span></li
	>`}function Pi(e){let{text:t}=e;return e.loading&&e.entries.length===0?s`<div aria-hidden="true"
			><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div
		></div>`:e.entries.length===0&&!e.error?s`<div class="empty">${e.view==="search"?t.emptySearch:t.empty}</div>`:s`
		<div class="head" aria-hidden="true"
			><span>${t.name}</span><span>${t.modified}</span
			><span class="size">${t.size}</span></div
		>
		<ul role="listbox" aria-label=${t.files} @keydown=${e.keydown}
			>${e.entries.map((i,o)=>Oi(e,i,o))}</ul
		>
		${e.next?s`<button class="more" type="button" ?disabled=${e.loading} @click=${e.loadMore}
						>${t.loadMore}</button
					>`:b}
	`}function Mi(e,t){let{text:i}=e,o={provider:t.label};return s`<div class="signin"
		><h2>${re(i.signInHeading,o)}</h2><p>${re(i.signInText,o)}</p
		><button type="button" class="primary" @click=${e.signIn}>${i.signIn}</button
		><div class="error" role="alert">${e.error}</div></div
	>`}function Ri(e,t,i){let{text:o}=e,r=(f,l)=>s`<button
			type="button"
			data-view=${f}
			aria-pressed=${e.view===f?"true":"false"}
			@click=${()=>e.show(f)}
			>${l}</button
		>`,a=e.providers.length>1?s`<div class="tabs" role="group" aria-label=${o.providers}
					>${e.providers.map(f=>s`<button
								type="button"
								data-provider=${f.id}
								aria-pressed=${f===t?"true":"false"}
								@click=${()=>e.choose(f.id)}
								>${f.label}</button
							>`)}</div
				>`:b,n=t.search?s`<office-ui-search
				placeholder=${o.searchPlaceholder}
				.value=${e.query}
				@input=${e.search}
			></office-ui-search>`:b,c=t.signOut?s`<button type="button" data-action="sign-out" @click=${e.signOut}
				>${o.signOut}</button
			>`:b;return s`<div class="bar"
		>${a}<div class="tabs"
			>${t.recent?r("recent",o.recent):b}${r("files",o.myFiles)}</div
		>${n}<span class="grow"></span><span class="account">${i.name}</span> ${c}</div
	>`}function qi(e){let{text:t}=e;return s`<form class="bar link" @submit=${e.openLink}
		><input
			type="text"
			aria-label=${t.openLink}
			placeholder=${t.openLinkPlaceholder}
		/><button type="submit" ?disabled=${e.opening!==void 0}
			>${t.openLinkButton}</button
		></form
	>`}function Ii(e){let{text:t,progress:i}=e;if(!e.opening)return b;let o=e.entries.find(n=>n.id===e.opening)?.name??t.openLink,r=i?.total&&i.total>0?Math.min(100,Math.round(i.loaded/i.total*100)):void 0,a=r===void 0?re(t.opening,{name:o}):re(t.openingPercent,{name:o,percent:String(r)});return s`<div class="status"
		><span role="status" data-progress=${g(r)}>${a}</span
		><button type="button" data-action="cancel" @click=${e.cancel}>${t.cancel}</button></div
	>`}function _i(e){return s`<nav aria-label=${e.text.location}
		><ol
			>${e.path.map((t,i)=>s`<li
						><button
							type="button"
							data-crumb=${i}
							aria-current=${g(e.view==="files"&&i===e.path.length-1?"page":void 0)}
							@click=${()=>e.enter(i)}
							>${i===0?e.text.myFiles:t.name}</button
						></li
					>`)}</ol
		></nav
	>`}function Ui(e,t,i){return s`<div aria-busy=${e.loading?"true":"false"}
		>${Ri(e,t,i)}${t.openLink?qi(e):b}${e.view==="files"?_i(e):b}${Pi(e)}${Ii(e)} <div class="error" role="alert">${e.error}</div></div
	>`}var Hi=["docx","xlsx","pptx","vsdx"],Fi="\0link",Ni=class extends S{static styles=$(Di);static properties={providers:{attribute:!1},accept:{attribute:!1},labels:{attribute:!1},searchDelay:{type:Number,attribute:"search-delay"},locale:{type:String},active:{state:!0},view:{state:!0},path:{state:!0},entries:{state:!0},next:{state:!0},loading:{state:!0},error:{state:!0},query:{state:!0},opening:{state:!0},progress:{state:!0},focusIndex:{state:!0}};listAbort;openAbort;searchTimer;accountKey="";subscriptions=[];constructor(){super(),this.providers=[],this.accept=Hi,this.labels={},this.searchDelay=300,this.locale=void 0,this.active=void 0,this.view="files",this.path=[],this.entries=[],this.next=void 0,this.loading=!1,this.error="",this.query="",this.opening=void 0,this.progress=void 0,this.focusIndex=0}get text(){return{...Ai,...this.labels}}get provider(){return this.providers.find(e=>e.id===this.active)??this.providers[0]}connectedCallback(){super.connectedCallback(),this.subscribe()}disconnectedCallback(){super.disconnectedCallback(),this.unsubscribe(),this.listAbort?.abort(),this.openAbort?.abort(),clearTimeout(this.searchTimer),this.accountKey=""}willUpdate(e){e.has("providers")&&this.isConnected&&this.subscribe(),(e.has("providers")||e.has("active"))&&this.syncAccount()}subscribe(){this.unsubscribe();for(let e of this.providers)this.subscriptions.push(e.subscribe?.(()=>this.onAccountChange(e))??(()=>{}))}unsubscribe(){for(let e of this.subscriptions)e();this.subscriptions=[]}onAccountChange(e){e===this.provider&&this.syncAccount(),this.requestUpdate()}syncAccount(){let e=this.provider,t=e?`${e.id}\0${e.account()?.name??""}`:"";t!==this.accountKey&&(this.accountKey=t,this.listAbort?.abort(),this.openAbort?.abort(),this.entries=[],this.next=void 0,this.error="",this.query="",this.opening=void 0,this.loading=!1,this.path=[{id:void 0,name:this.text.myFiles}],this.view=e?.recent?"recent":"files",e?.account()&&this.load())}async fetch(e,t,i){let o={signal:t,...i===void 0?{}:{page:i}};return this.view==="recent"?e.recent(o):this.view==="search"?e.search(this.query.trim(),o):e.list(this.path[this.path.length-1]?.id,o)}async load(e=!1){let t=this.provider;if(!t)return;this.listAbort?.abort();let i=new AbortController;this.listAbort=i,this.loading=!0,this.error="",e||(this.entries=[],this.next=void 0,this.focusIndex=0);try{let o=await this.fetch(t,i.signal,e?this.next:void 0);if(i.signal.aborted)return;this.entries=e?[...this.entries,...o.entries]:o.entries,this.next=o.next}catch(o){i.signal.aborted||(this.error=te(o,this.text.failed))}finally{this.listAbort===i&&(this.loading=!1)}}show(e){this.view=e,this.load()}enter(e){let t=this.path.slice(0,e+1);this.path=t,this.show("files")}async signIn(){this.error="";try{await this.provider?.signIn(),this.syncAccount()}catch(e){this.error=te(e,this.text.failed)}this.requestUpdate()}async signOut(){try{await this.provider?.signOut?.(),this.syncAccount()}catch(e){this.error=te(e,this.text.failed)}this.requestUpdate()}onSearchInput(e){this.query=e.target.value,clearTimeout(this.searchTimer),this.searchTimer=setTimeout(()=>{this.query.trim()?this.show("search"):this.view==="search"&&this.show(this.provider?.recent?"recent":"files")},this.searchDelay)}accepted(e){return e.type==="folder"||e.kind!==void 0&&this.accept.includes(e.kind)}activate(e){if(e.type==="folder")return this.path=this.view==="files"?[...this.path,e]:[this.path[0],e],this.show("files");this.opening||!this.accepted(e)||this.run(e.id,t=>this.provider.open(e,t))}async openLink(e){this.opening||!e.trim()||await this.run(Fi,t=>this.provider.openLink(e.trim(),t))}async run(e,t){let i=new AbortController;this.openAbort=i,this.opening=e,this.progress=void 0,this.error="";try{let o=await t({signal:i.signal,onProgress:(r,a)=>{i.signal.aborted||(this.progress=a===void 0?{loaded:r}:{loaded:r,total:a})}});if(i.signal.aborted)return;this.fire("office-cloud-file-open",{providerId:this.provider.id,file:o})}catch(o){i.signal.aborted||(this.error=te(o,this.text.failed))}finally{this.openAbort===i&&(this.opening=void 0,this.progress=void 0)}}onKeydown(e){let t=this.entries.length-1,i={ArrowDown:this.focusIndex+1,ArrowUp:this.focusIndex-1,Home:0,End:t};if(e.key in i)e.preventDefault(),this.focusIndex=Math.max(0,Math.min(t,i[e.key])),this.renderRoot.querySelector(`[data-index="${this.focusIndex}"]`)?.focus();else if(e.key==="Enter"||e.key===" "){let o=this.entries[this.focusIndex];if(!o)return;e.preventDefault(),this.activate(o)}}viewModel(){return{text:this.text,providers:this.providers,locale:this.locale,view:this.view,path:this.path,entries:this.entries,next:this.next,loading:this.loading,error:this.error,query:this.query,opening:this.opening,progress:this.progress,focusIndex:this.focusIndex,accepted:e=>this.accepted(e),select:(e,t)=>{this.focusIndex=e,this.activate(t)},show:e=>this.show(e),enter:e=>this.enter(e),loadMore:()=>{this.load(!0)},choose:e=>{this.active=e},signIn:()=>{this.signIn()},signOut:()=>{this.signOut()},search:e=>this.onSearchInput(e),openLink:e=>{e.preventDefault();let t=e.currentTarget.querySelector("input");t&&this.openLink(t.value)},cancel:()=>this.openAbort?.abort(),keydown:e=>this.onKeydown(e)}}render(){let e=this.provider;if(!e)return b;let t=e.account(),i=this.viewModel();return t?Ui(i,e,t):Mi(i,e)}},Bi=k("office-ui-cloud-files",()=>Ni,[zt]),Ki=`:host {
	display: block;
	min-width: 0;
}
.places {
	display: flex;
	flex-wrap: wrap;
	gap: var(--office-space-1);
	margin-bottom: var(--office-space-4);
	border-bottom: var(--office-border-width) solid var(--office-border);
}
.places button {
	position: relative;
	padding: var(--office-space-2) var(--office-space-3);
	border: 0;
	border-radius: var(--office-radius-sm) var(--office-radius-sm) 0 0;
	background: transparent;
	color: var(--office-muted-foreground);
	font: inherit;
	font-size: var(--office-font-size-md);
	font-weight: var(--office-font-weight-medium);
	cursor: pointer;
}
.places button:hover {
	color: var(--office-foreground);
	box-shadow: inset 0 calc(-1 * var(--office-border-width-thick)) 0 var(--office-border);
}
.places button[aria-selected='true'] {
	color: var(--office-foreground);
}
.places button[aria-selected='true']::after {
	position: absolute;
	right: var(--office-space-2);
	bottom: calc(-1 * var(--office-border-width));
	left: var(--office-space-2);
	height: var(--office-border-width-thick);
	border-radius: var(--office-border-width);
	background: var(--office-accent);
	content: '';
}
.places button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
.panel {
	min-width: 0;
}
slot[hidden] {
	display: none;
}
@media (forced-colors: active) {
	.places button[aria-selected='true']::after {
		background: Highlight;
	}
}
`,ht={thisDevice:"This device",places:"Places"},we="device",ut={ArrowLeft:-1,ArrowRight:1,ArrowUp:-1,ArrowDown:1},ji=class extends S{static styles=$(Ki);static properties={providers:{attribute:!1},accept:{attribute:!1},labels:{attribute:!1},locale:{type:String},selected:{type:String}};constructor(){super(),this.providers=[],this.accept=void 0,this.labels={},this.locale=void 0,this.selected=we}get places(){let e=this.labels.thisDevice??ht.thisDevice;return[{id:we,label:e},...this.providers.map(t=>({id:t.id,label:t.label}))]}get place(){return this.places.some(e=>e.id===this.selected)?this.selected:we}choose(e,t=!1){e!==this.place&&(this.selected=e,this.fire("office-open-place-change",{place:e})),t&&this.updateComplete.then(()=>this.renderRoot.querySelector(`[data-place="${CSS.escape(e)}"]`)?.focus())}onKeydown(e){let{places:t}=this,i=t.findIndex(r=>r.id===this.place),o=e.key==="Home"?0:e.key==="End"?t.length-1:e.key in ut?(i+ut[e.key]+t.length)%t.length:-1;o<0||(e.preventDefault(),this.choose(t[o].id,!0))}render(){if(!this.providers.length)return s`<slot></slot>`;let e=this.place,t=this.providers.find(i=>i.id===e);return s`<div
				class="places"
				role="tablist"
				aria-label=${this.labels.places??ht.places}
				@keydown=${this.onKeydown}
				>${this.places.map(i=>s`<button
							type="button"
							role="tab"
							id=${`place-${i.id}`}
							data-place=${i.id}
							aria-selected=${i.id===e?"true":"false"}
							aria-controls="panel"
							tabindex=${i.id===e?0:-1}
							@click=${()=>this.choose(i.id)}
							>${i.label}</button
						>`)}</div
			><div id="panel" class="panel" role="tabpanel" aria-labelledby=${`place-${e}`}
				>${t?s`<office-ui-cloud-files
								.providers=${[t]}
								.accept=${this.accept??["docx","xlsx","pptx","vsdx"]}
								.labels=${this.labels}
								.locale=${this.locale}
							></office-ui-cloud-files>`:b}<slot ?hidden=${t!==void 0}></slot
			></div>`}},os=k("office-ui-open-places",()=>ji,[Bi]),Wi=`:host {
	display: block;
	min-width: 0;
	color: var(--office-foreground);
}
.heading {
	margin: 0;
	font-size: var(--office-font-size-lg);
	font-weight: var(--office-font-weight-bold);
}
.description {
	margin: var(--office-space-1) 0 var(--office-space-3);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-md);
}
.services {
	display: grid;
	gap: var(--office-space-2);
	margin: 0;
	padding: 0;
	list-style: none;
}
.service {
	display: flex;
	align-items: center;
	gap: var(--office-space-3);
	padding: var(--office-space-3);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
	background: var(--office-surface);
}
.badge {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex: none;
	width: var(--office-control-height);
	height: var(--office-control-height);
	border-radius: var(--office-radius-sm);
	background: var(--office-accent);
	color: var(--office-accent-foreground);
	font-weight: var(--office-font-weight-bold);
}
.details {
	display: grid;
	flex: 1;
	min-width: 0;
}
.name {
	font-weight: var(--office-font-weight-bold);
}
.account,
.managed {
	overflow: hidden;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-sm);
	text-overflow: ellipsis;
	white-space: nowrap;
}
.error {
	color: var(--office-danger);
	font-size: var(--office-font-size-sm);
}
button {
	flex: none;
	min-height: var(--office-control-height);
	padding: 0 var(--office-space-3);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-surface);
	color: var(--office-foreground);
	font: inherit;
	cursor: pointer;
}
button.primary {
	border-color: var(--office-accent);
	background: var(--office-accent);
	color: var(--office-accent-foreground);
}
button:hover:not(:disabled) {
	background: var(--office-backstage-item-hover);
}
button.primary:hover:not(:disabled) {
	background: var(--office-accent-hover);
}
button:disabled {
	cursor: default;
	opacity: 0.6;
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
@media (max-width: 30rem) {
	.service {
		flex-wrap: wrap;
	}
}

/* See theme.ts. */
@media (forced-colors: active) {
	.badge,
	button.primary {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,Vi={heading:"Connected services",description:"Link your storage to open and save files from every app.",notConnected:"Not connected",connect:"Connect",disconnect:"Disconnect",managed:"Managed by your organization",failed:"Could not update {provider}. Try again."},Gi=class extends S{static styles=$(Wi);static properties={providers:{attribute:!1},labels:{attribute:!1},headingLevel:{type:Number,attribute:"heading-level"},busy:{state:!0},failed:{state:!0}};subscriptions=[];constructor(){super(),this.providers=[],this.labels={},this.headingLevel=2,this.busy=null,this.failed=null}connectedCallback(){super.connectedCallback(),this.subscribe()}disconnectedCallback(){super.disconnectedCallback(),this.unsubscribe()}willUpdate(e){e.has("providers")&&this.isConnected&&this.subscribe()}label(e,t){let i=this.labels[e]??Vi[e];return t?i.replaceAll("{provider}",t.label):i}subscribe(){this.unsubscribe();for(let e of this.providers)this.subscriptions.push(e.subscribe?.(()=>this.requestUpdate())??(()=>{}))}unsubscribe(){for(let e of this.subscriptions.splice(0))e()}async toggle(e){let t=!e.account();this.busy=e.id,this.failed=null;try{t?await e.signIn():await e.signOut?.(),this.fire("office-connected-service-change",{providerId:e.id,connected:!!e.account()})}catch{this.failed=e.id}finally{this.busy=null,this.requestUpdate()}}row(e){let t=e.account(),i=this.busy===e.id,o=t?e.signOut?this.label("disconnect"):null:this.label("connect");return s`<li class="service" data-provider=${e.id}>
			<span class="badge" aria-hidden="true">${e.label.slice(0,1)}</span>
			<span class="details">
				<span class="name">${e.label}</span>
				<span class="account"
					>${t?`${t.name}${t.email&&t.email!==t.name?` (${t.email})`:""}`:this.label("notConnected")}</span
				>
				${this.failed===e.id?s`<span class="error" role="alert">${this.label("failed",e)}</span>`:b}
			</span>
			${o?s`<button
							type="button"
							class=${t?"secondary":"primary"}
							?disabled=${i}
							aria-busy=${i?"true":"false"}
							aria-label=${`${o} ${e.label}`}
							@click=${()=>{this.toggle(e)}}
						>
							${o}
						</button>`:s`<span class="managed">${this.label("managed")}</span>`}
		</li>`}render(){if(!this.providers.length)return b;let e=Math.min(6,Math.max(1,Math.round(this.headingLevel)||2));return s`<section aria-labelledby="heading">
			<div id="heading" class="heading" role="heading" aria-level=${e}
				>${this.label("heading")}</div
			>
			<p class="description">${this.label("description")}</p>
			<ul class="services">
				${this.providers.map(t=>this.row(t))}
			</ul>
		</section>`}},rs=k("office-ui-connected-services",()=>Gi),K={uploadingStart:"Saving\u2026",uploading:"Saving\u2026 {percent}%",checking:"Checking for changes\u2026",downloading:"Getting the latest version\u2026 {percent}%",downloadingUnknown:"Getting the latest version\u2026",merging:"Combining edits\u2026"},pt=(e,t)=>String(Math.max(0,Math.min(100,Math.round(e/t*100))));function as(e,t=i=>i){switch(e.phase){case"uploading":return e.loaded>0&&e.total>0?t(K.uploading).replace("{percent}",pt(e.loaded,e.total)):t(K.uploadingStart);case"checking":return t(K.checking);case"downloading":return e.total?t(K.downloading).replace("{percent}",pt(e.loaded,e.total)):t(K.downloadingUnknown);case"merging":return t(K.merging)}}var Yi=`:host {
	--_card: var(--_office-look-cards) var(--office-background);
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
	min-height: var(--office-find-bar-height);
	padding: var(--office-space-1) var(--office-space-2) var(--office-space-1) var(--office-space-3);
	border: var(--_office-look-card-edge, 0);
	border-bottom: var(
		--_office-look-card-edge,
		var(--office-border-width) solid var(--office-border)
	);
	border-radius: var(--_office-look-toolbar-radius, 0);
	margin: var(--_office-look-gap, 0) var(--_office-look-gap, 0) 0;
	box-shadow: var(--_office-look-card-shadow, none);
	background: var(--_card, var(--office-surface));
	color: var(--office-foreground);
	font: var(--office-font-size-sm) var(--office-font);
}
:host(:not([open])) {
	display: none;
}
.find-content {
	flex: 1;
	min-width: 0;
}
.replace-fields {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--office-space-2);
	margin-top: var(--office-space-2);
}
.replace-fields label {
	flex: 0 1 auto;
}
.replace-fields label:first-child {
	flex: 1;
}
.replace-fields textarea {
	min-width: var(--office-find-replace-field-min-width);
	width: 100%;
	box-sizing: border-box;
	min-height: var(--office-input-height);
	padding: var(--office-space-1);
	font: inherit;
	color: inherit;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-background);
}
.replace-fields office-ui-select {
	min-width: var(--office-find-replace-select-min-width);
}
.find-error {
	color: var(--office-danger);
	margin-bottom: 0;
}
[role='search'] {
	display: flex;
	flex: 1;
	align-items: center;
	gap: var(--office-space-1);
	min-width: 0;
	max-width: var(--office-find-max-width);
}
label {
	display: flex;
	flex: 1;
	align-items: center;
	gap: var(--office-space-1-5);
	min-width: 0;
}
input {
	flex: 1;
	min-width: 0;
	min-height: var(--office-input-height);
	padding: var(--office-space-0) var(--office-space-1-5);
	font: inherit;
	color: inherit;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-background);
}
button {
	min-height: var(--office-input-height);
	padding: var(--office-space-0) var(--office-space-2);
	font: inherit;
	color: inherit;
	cursor: pointer;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-background);
	-webkit-user-select: none;
	user-select: none;
}
button:disabled {
	opacity: 0.5;
	cursor: default;
}
.status {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
	color: var(--office-muted-foreground);
}
.close {
	margin-inline-start: auto;
	width: var(--office-target-size);
	padding: 0;
	border-color: transparent;
	background: transparent;
	font-size: var(--office-font-size-xl);
	line-height: 1;
}
input:focus-visible,
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
@media (max-width: 760px) {
	:host {
		flex-wrap: wrap;
	}
	[role='search'] {
		flex-wrap: wrap;
	}
}
`;function Xi(e){return s`<div class="replace-fields">
		<label
			>Replace with
			<textarea
				rows="2"
				aria-label="Replace with"
				spellcheck="false"
				maxlength=${g(e.replacementMaxlength>0?String(e.replacementMaxlength):void 0)}
				.value=${pe(e.replacement)}
				?disabled=${e.disabled}
				@input=${t=>e.options({replacement:t.target.value})}
			></textarea>
		</label>
		<label
			>Search in
			<office-ui-select
				aria-label="Search scope"
				.value=${e.scope}
				.options=${e.scopeOptions}
				?disabled=${e.disabled}
				@change=${t=>e.options({scope:t.currentTarget.value})}
			></office-ui-select
		></label>
		<label class="match-case"
			><office-ui-checkbox
				aria-label="Match case"
				.checked=${e.matchCase}
				?disabled=${e.disabled||e.matchCaseDisabled}
				@change=${t=>e.options({matchCase:t.currentTarget.checked})}
			></office-ui-checkbox
			>Match case</label
		>
		<button
			type="button"
			data-action="replace"
			?disabled=${e.disabled||e.replaceDisabled}
			@click=${()=>e.replace("current")}
			>Replace</button
		>
		<button
			type="button"
			data-action="replace-all"
			?disabled=${e.disabled||e.replaceAllDisabled}
			@click=${()=>e.replace("all")}
			>Replace All</button
		>
	</div>`}var Ji=class extends S{static shadowRootOptions={..._.shadowRootOptions,delegatesFocus:!0};static styles=$(Yi);static properties={open:x,disabled:x,navigationDisabled:{attribute:"navigation-disabled",...x},label:{type:String},inputLabel:{attribute:"input-label",type:String},placeholder:{type:String},maxlength:{type:String},previousLabel:{attribute:"previous-label",type:String},nextLabel:{attribute:"next-label",type:String},closeLabel:{attribute:"close-label",type:String},value:{attribute:!1},status:{attribute:!1},statusTitle:{attribute:!1},replaceMode:{attribute:"replace-mode",...x},replacement:{attribute:!1},replacementMaxlength:{attribute:"replacement-maxlength",type:Number},scope:{attribute:!1},scopeOptions:{attribute:!1},matchCase:{attribute:"match-case",...x},matchCaseDisabled:{attribute:"match-case-disabled",...x},replaceDisabled:{attribute:"replace-disabled",...x},replaceAllDisabled:{attribute:"replace-all-disabled",...x},error:{attribute:!1}};constructor(){super(),this.open=!1,this.disabled=!1,this.navigationDisabled=!1,this.label=null,this.inputLabel=null,this.placeholder=null,this.maxlength=null,this.previousLabel=null,this.nextLabel=null,this.closeLabel=null,this.value="",this.status="",this.statusTitle="",this.replaceMode=!1,this.replacement="",this.replacementMaxlength=0,this.scope="",this.scopeOptions=[],this.matchCase=!0,this.matchCaseDisabled=!1,this.replaceDisabled=!1,this.replaceAllDisabled=!1,this.error="",this.addEventListener("keydown",e=>{e.key==="Escape"&&!e.defaultPrevented&&this.onKey(e)})}get input(){return this.renderRoot.querySelector("input")}show(){this.open=!0,this.input?.focus(),this.input?.select()}close(){h(this.open)&&(this.open=!1,this.fire("office-find-close",{}))}step(e){h(this.navigationDisabled)||this.fire("office-find-step",{direction:e})}onInput(e){this.value=e.target.value,this.fire("office-find-input",{query:this.value})}onKey(e){e.isComposing||(e.key==="Enter"?(e.preventDefault(),this.step(e.shiftKey?"previous":"next")):e.key==="Escape"&&(e.preventDefault(),e.stopPropagation(),this.value?(this.value="",this.fire("office-find-input",{query:""}),h(this.replaceMode)||this.input?.focus()):this.close()))}replaceOptions(e){h(this.disabled)||(e.replacement!==void 0&&(this.replacement=e.replacement),e.scope!==void 0&&(this.scope=e.scope),e.matchCase!==void 0&&!h(this.matchCaseDisabled)&&(this.matchCase=e.matchCase),this.fire("office-find-options",{replacement:this.replacement,scope:this.scope,matchCase:this.matchCase}))}render(){let e=Number(this.maxlength),t=h(this.disabled),i=h(this.navigationDisabled)||t,o=this.closeLabel??"Close Find";return s`
			<div class="find-content">
				<div role="search" aria-label=${this.label??"Find"}>
					<label>
						Find
						<input
							type="search"
							autocomplete="off"
							spellcheck="false"
							aria-describedby="status"
							aria-label=${this.inputLabel??"Find"}
							placeholder=${this.placeholder??""}
							maxlength=${g(Number.isInteger(e)&&e>0?String(e):void 0)}
							.value=${pe(this.value)}
							?disabled=${t}
							@input=${this.onInput}
							@keydown=${this.onKey}
						/>
					</label>
					<button
						type="button"
						data-action="previous"
						aria-label=${this.previousLabel??"Previous result"}
						?disabled=${i}
						@click=${()=>this.step("previous")}
						>Previous</button
					>
					<button
						type="button"
						data-action="next"
						aria-label=${this.nextLabel??"Next result"}
						?disabled=${i}
						@click=${()=>this.step("next")}
						>Next</button
					>
					<span
						id="status"
						class="status"
						role="status"
						aria-live="polite"
						aria-atomic="true"
						title=${this.statusTitle}
						>${this.status}</span
					>
				</div>
				${h(this.replaceMode)?Xi({replacement:this.replacement,replacementMaxlength:this.replacementMaxlength,scope:this.scope,scopeOptions:this.scopeOptions,matchCase:this.matchCase,matchCaseDisabled:h(this.matchCaseDisabled),disabled:t,replaceDisabled:h(this.replaceDisabled),replaceAllDisabled:h(this.replaceAllDisabled),options:r=>this.replaceOptions(r),replace:r=>{!t&&!h(r==="current"?this.replaceDisabled:this.replaceAllDisabled)&&this.fire("office-find-replace",{mode:r})}}):null}
				${this.error?s`<p class="find-error" role="alert">${this.error}</p>`:null}
			</div>
			<button
				type="button"
				class="close"
				data-action="close"
				aria-label=${o}
				title="${o} (Esc)"
				@click=${this.close}
				>×</button
			>
		`}},ss=k("office-ui-find-bar",()=>Ji),Qi=`:host {
	display: block;
	max-width: var(--office-print-preview-width);
	font: var(--office-font-size-sm) var(--office-font);
	color: var(--office-foreground);
}
.sheet {
	padding: var(--office-space-3);
	border: var(--office-border-width) solid var(--office-border);
	background: var(--office-paper);
	box-shadow: var(--office-shadow-sm);
}
.sheet > * {
	display: block;
	width: 100%;
	height: auto;
}
.empty {
	color: var(--office-muted-foreground);
}
.nav {
	display: flex;
	align-items: center;
	justify-content: center;
	gap: var(--office-space-2);
	margin-top: var(--office-space-2);
	-webkit-user-select: none;
	user-select: none;
}
.nav[hidden] {
	display: none;
}
button {
	min-width: var(--office-target-size);
	min-height: var(--office-target-size);
	font: inherit;
	color: inherit;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-background);
	cursor: pointer;
}
button:disabled {
	opacity: 0.5;
	cursor: default;
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
`,Zi=class extends S{static styles=$(Qi);static properties={label:{type:String},emptyLabel:{attribute:"empty-label",type:String}};list=[];current=0;clone;constructor(){super(),this.label=null,this.emptyLabel=null}get pages(){return this.list}set pages(e){this.list=e,this.current=Math.min(this.current,Math.max(0,e.length-1)),this.requestUpdate("pages")}get index(){return this.current}set index(e){let t=Math.max(0,Math.min(this.list.length-1,Math.trunc(e)||0));t!==this.current&&(this.current=t,this.requestUpdate("index"))}go(e){let t=this.current;this.index=e,this.current!==t&&this.fire("office-print-preview-page",{index:this.current})}willUpdate(e){if(!e.has("pages")&&!e.has("index")&&this.clone!==void 0)return;let t=this.list[this.current];if(!t){this.clone=void 0;return}let i=this.ownerDocument.importNode(t,!0);i instanceof Element&&(i.removeAttribute("style"),i.removeAttribute("tabindex"),i.querySelectorAll("[tabindex]").forEach(o=>o.removeAttribute("tabindex"))),this.clone=i}render(){let e=this.list.length,t=this.label??"Print preview";return s`
			<div
				class="sheet"
				role="img"
				aria-label=${e>1?`${t}, page ${this.current+1} of ${e}`:t}
				>${this.clone??s`<p class="empty">${this.emptyLabel??"Nothing to print."}</p>`}</div
			>
			<div class="nav" ?hidden=${e<2}>
				<button
					type="button"
					aria-label="Previous page"
					?disabled=${this.current===0}
					@click=${()=>this.go(this.current-1)}
					>‹</button
				>
				<span>${this.current+1} of ${e}</span>
				<button
					type="button"
					aria-label="Next page"
					?disabled=${this.current>=e-1}
					@click=${()=>this.go(this.current+1)}
					>›</button
				>
			</div>
		`}},ns=k("office-ui-print-preview",()=>Zi),eo="(max-height: 500px)";function to(e,t){return t??e}var io=class{controller;ribbon;load;constructor(e,t=()=>import("./NETY3PHI.js")){this.ribbon=e,this.load=t}ensure(){if(this.controller||!this.ribbon.hasAttribute("overflow-label"))return;let e=this.controller=new AbortController,{signal:t}=e;this.load().then(({wireRibbonTabCue:i})=>{t.aborted||t.addEventListener("abort",i(this.ribbon),{once:!0})},()=>{this.controller===e&&(this.controller=void 0)})}stop(){this.controller?.abort(),this.controller=void 0}};function oo(e){return e.map(t=>({id:t.id,label:t.label,contextual:t.contextual===!0,...t.keytip?{keytip:t.keytip}:{},...t.title?{title:t.title}:{}}))}function ro(e){return e.map(t=>{let i=t.dataset.ribbonTab;return t.setAttribute("role","tabpanel"),t.setAttribute("aria-label",t.dataset.label??i),{id:i,label:t.dataset.label??i,contextual:t.dataset.contextual!==void 0,...t.dataset.tabKeytip?{keytip:t.dataset.tabKeytip,...t.id?{keytipPanel:t.id}:{}}:{}}})}function ao(e,t,i){if(i==="Home")return e[0];if(i==="End")return e.at(-1);let o={ArrowRight:1,ArrowLeft:-1}[i];return o?e[(t+o+e.length)%e.length]:void 0}function so(e){let t=e?.parentElement;if(!e||!t||t.scrollWidth<=t.clientWidth)return;let i=e.getBoundingClientRect(),o=t.getBoundingClientRect();i.left<o.left?t.scrollLeft-=o.left-i.left:i.right>o.right&&(t.scrollLeft+=i.right-o.right)}var no=`:host {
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
`,lo=class extends S{static styles=$(no);static properties={selected:{type:String,noAccessor:!0},label:{type:String},fileLabel:{attribute:"file-label",type:String},noFile:{attribute:"no-file",...x},fileExpanded:{attribute:"file-expanded",type:String},fileKeytip:{attribute:"file-keytip",type:String},collapsible:x,collapsed:x,peek:x,collapseLabel:{attribute:"collapse-label",type:String},items:{attribute:!1},tabs:{state:!0}};tabCue=new io(this);chosen=null;constructor(){super(),this.label=null,this.fileLabel=null,this.noFile=!1,this.fileExpanded=null,this.fileKeytip=null,this.collapsible=!1,this.collapsed=!1,this.peek=!1,this.collapseLabel=null,this.items=null,this.tabs=[]}get selected(){if(this.items)return this.items.some(t=>t.id===this.chosen)?this.chosen??"":"";let e=this.shown();return e.find(t=>t.dataset.ribbonTab===this.chosen)?.dataset.ribbonTab??e[0]?.dataset.ribbonTab??""}set selected(e){this.chosen=e,this.reflectAttribute("selected",e,{}),this.requestUpdate("selected")}focusFile(){let e=this.fileButton();e?e.focus():this.focusTab()}focusTab(){this.renderRoot.querySelector('[role="tab"][aria-selected="true"]')?.focus()}tabButton(e){return this.renderRoot.querySelector(`[role="tab"][data-tab="${CSS.escape(e)}"]`)}fileButton(){return this.noFile?null:this.renderRoot.querySelector(".file")}setTabHidden(e,t,i){let o=this.panels().find(a=>a.dataset.ribbonTab===e);if(!o)return;let r=new Set((o.dataset.tabHiddenBy??"").split(" ").filter(Boolean));i?r.add(t):r.delete(t),r.size?o.dataset.tabHiddenBy=[...r].join(" "):delete o.dataset.tabHiddenBy,o.toggleAttribute("data-tab-hidden",r.size>0)}panels(){return[...this.children].filter(e=>e instanceof HTMLElement&&!!e.dataset.ribbonTab)}shown(){return this.panels().filter(e=>e.dataset.tabHidden===void 0)}build(){this.tabs=this.items?oo(this.items):ro(this.shown())}userCollapsed;shortQuery;applyAuto=()=>{if(!this.collapsible)return;let e=to(this.shortQuery?.matches??!1,this.userCollapsed);e!==this.collapsed&&(this.collapsed=e,this.peek=!1)};setCollapsed(e){this.userCollapsed=e,e!==this.collapsed&&(this.collapsed=e,this.peek=!1,this.fire("office-ribbon-collapse",{collapsed:e}))}onOutside=e=>{e.composedPath().includes(this)||(this.peek=!1)};onTabDoubleClick(e){this.collapsible&&e.target.closest?.('[role="tab"]')&&this.setCollapsed(!this.collapsed)}onPanelClick(e){if(!this.collapsed||!this.peek)return;let t=e.target.closest?.("button");t&&!t.hasAttribute("aria-haspopup")&&!t.closest('[role="tablist"]')&&(this.peek=!1)}willUpdate(e){if(e.has("items")&&this.build(),e.has("collapsible")&&this.applyAuto(),e.has("peek")){let t=this.ownerDocument;this.peek?t.addEventListener("pointerdown",this.onOutside,!0):t.removeEventListener("pointerdown",this.onOutside,!0)}}choose(e){this.collapsible&&this.collapsed&&(this.peek=!0),!(e===this.selected&&!this.items)&&this.fire("office-ribbon-select",{tab:e},!0)&&(this.selected=e)}onTabClick(e){let t=e.target.closest?.('[role="tab"]');t&&this.choose(t.dataset.tab)}onHostKey=e=>{this.collapsible&&e.key==="F1"&&e.ctrlKey?(e.preventDefault(),this.setCollapsed(!this.collapsed)):e.key==="Escape"&&this.peek&&(this.peek=!1)};onKey(e){let t=[...this.renderRoot.querySelectorAll('[role="tab"]')],i=e.target.closest?.('[role="tab"]'),o=i?t.indexOf(i):t.findIndex(n=>n.dataset.tab===this.selected),r=ao(t,o,e.key);if(!r)return;e.preventDefault();let a=r.dataset.tab;this.items?.some(n=>n.id===a&&n.activateOnFocus===!1)||this.choose(a),this.items?r.focus():this.focusTab()}watcher;connectedCallback(){this.build(),super.connectedCallback(),this.addEventListener("keydown",this.onHostKey),this.shortQuery=this.ownerDocument.defaultView?.matchMedia?.(eo),this.shortQuery?.addEventListener("change",this.applyAuto),this.tabCue.ensure(),this.applyAuto();let e=this.ownerDocument.defaultView?.MutationObserver;this.watcher=e?new e(()=>this.build()):void 0,this.watcher?.observe(this,{attributes:!0,subtree:!0,attributeFilter:["data-tab-hidden","data-label"]})}disconnectedCallback(){super.disconnectedCallback(),this.removeEventListener("keydown",this.onHostKey),this.watcher?.disconnect(),this.tabCue.stop(),this.shortQuery?.removeEventListener("change",this.applyAuto),this.ownerDocument.removeEventListener("pointerdown",this.onOutside,!0),this.watcher=void 0}revealed;updated(){let e=this.selected;this.isConnected&&this.tabCue.ensure();let t=this.collapsed&&!this.peek;if(!this.items)for(let i of this.panels())i.hidden=t||i.dataset.ribbonTab!==e;this.revealed?.selected===e&&this.revealed.tabs===this.tabs||(this.revealed={selected:e,tabs:this.tabs},so(this.tabButton(e)))}render(){let e=this.selected;return s`
			<div class="head" part="head">
				<slot name="quick-access"></slot>
				<button
					class="file"
					part="file"
					type="button"
					aria-haspopup="dialog"
					aria-expanded=${String(this.fileExpanded==="true")}
					data-keytip=${g(this.noFile?void 0:this.fileKeytip??void 0)}
					?hidden=${h(this.noFile)}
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
					${this.tabs.map(t=>s`<button
								type="button"
								role="tab"
								id="tab-${t.id}"
								data-tab=${t.id}
								data-contextual=${g(t.contextual?"":void 0)}
								data-keytip=${g(t.keytip)}
								data-keytip-panel=${g(t.keytipPanel)}
								title=${g(t.title)}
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
					${A("chevronLeft","glyph")}
				</button>
			</div>
			<slot @slotchange=${this.build} @click=${this.onPanelClick}></slot>
		`}},ls=k("office-ui-ribbon",()=>lo),co=`:host {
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
`,fo=class extends S{static modeEvent="office-ribbon-mode";static commentsEvent="office-ribbon-comments";static shareEvent="office-ribbon-share";static styles=$(co);static properties={modes:{attribute:!1},mode:{type:String},modeLabel:{attribute:"mode-label",type:String},commentsLabel:{attribute:"comments-label",type:String},commentsTitle:{attribute:"comments-title",type:String},commentsPressed:{attribute:"comments-pressed",...x},commentsCount:{attribute:"comments-count",type:Number},noComments:{attribute:"no-comments",...x},shareLabel:{attribute:"share-label",type:String},shareTitle:{attribute:"share-title",type:String},sharePressed:{attribute:"share-pressed",...x},noShare:{attribute:"no-share",...x}};constructor(){super(),this.modes=[],this.mode="",this.modeLabel="Editing mode",this.commentsLabel="Comments",this.commentsTitle=null,this.commentsPressed=!1,this.commentsCount=0,this.noComments=!1,this.shareLabel="Share",this.shareTitle=null,this.sharePressed=!1,this.noShare=!1}control(e){return this.renderRoot.querySelector(`[part="${e}"]`)}onMode(e){e.stopPropagation();let t=e.target,i=t.value;t.value=this.mode,i!==this.mode&&this.fire(this.events().modeEvent,{mode:i})}events(){return this.constructor}updated(){let e=this.control("mode-select");e&&e.value!==this.mode&&(e.value=this.mode)}render(){let e=this.modes??[],t=Number(this.commentsCount)||0,i=this.commentsTitle??this.commentsLabel,o=this.shareTitle??this.shareLabel;return s`<label class="mode" part="mode" ?hidden=${e.length===0}>${A("pencil","glyph")}<select class="mode-select" part="mode-select" aria-label=${this.modeLabel} title=${this.modeLabel} @change=${this.onMode}>${e.map(r=>s`<option value=${r.value} ?selected=${r.value===this.mode}>${r.label}</option>`)}</select></label><button class="comments" part="comments" type="button" aria-label=${this.commentsLabel} title=${t>0?`${i} (${t})`:i} aria-pressed=${String(h(this.commentsPressed))} ?hidden=${h(this.noComments)} @click=${()=>this.fire(this.events().commentsEvent,{})}>${A("message","glyph")}<span class="label">${this.commentsLabel}</span>${t>0?s`<span class="badge" aria-hidden="true">${t}</span>`:""}</button><button class="share" part="share" type="button" aria-label=${this.shareLabel} title=${o} aria-pressed=${String(h(this.sharePressed))} ?hidden=${h(this.noShare)} @click=${()=>this.fire(this.events().shareEvent,{})}>${A("share","glyph")}<span class="label">${this.shareLabel}</span></button>`}},cs=k("office-ui-ribbon-actions",()=>fo),ho=`:host {
	display: inline-flex;
	vertical-align: middle;
}
button {
	box-sizing: border-box;
	position: relative;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: var(--office-space-1-5);
	min-width: var(--office-target-size);
	min-height: var(--office-target-size);
	padding: 0 var(--office-space-2);
	border: var(--office-border-width) solid transparent;
	border-radius: var(--office-radius);
	background: transparent;
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size-sm);
	cursor: pointer;
	white-space: nowrap;
}
:host([variant='stacked']) button {
	flex-direction: column;
	padding: var(--office-space-1) var(--office-space-2);
}
button:hover:not(:disabled) {
	background: var(--office-surface);
}
button:active:not(:disabled) {
	background: var(--office-selected);
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
button[aria-pressed='true'],
button[aria-expanded='true'] {
	border-color: var(--office-accent);
	background: var(--office-surface);
}
:host([active]) button {
	background: var(--office-command-active);
	color: var(--office-accent-ink);
}
button:disabled {
	opacity: 0.5;
	cursor: not-allowed;
}
img.glyph,
svg {
	width: var(--office-icon-size-ml);
	height: var(--office-icon-size-ml);
	flex: none;
	color: var(--office-command-icon-color);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
img.glyph {
	object-fit: contain;
}
svg.glyph:not([data-painted]) {
	display: none;
}
.label[hidden],
.caret[hidden],
.badge[hidden] {
	display: none;
}
/* Office trails a menu chevron after the last line of the label. */
.caret {
	display: inline-block;
	width: var(--office-icon-size-xs);
	height: var(--office-icon-size-xs);
	margin-inline-start: var(--office-space-0);
	vertical-align: middle;
	color: var(--office-muted-foreground);
}
.badge {
	position: absolute;
	top: 0;
	inset-inline-end: 0;
	padding: 0 var(--office-space-0);
	border-radius: var(--office-radius-full);
	background: var(--office-accent);
	color: var(--office-accent-foreground);
	font-size: var(--office-font-size-3xs);
}

/* Large ribbon command: a big glyph above a two-line label. */
:host([size='large']) button {
	flex-direction: column;
	justify-content: flex-start;
	gap: var(--office-space-0);
	min-width: var(--office-command-large-min-width);
	max-width: var(--office-command-large-max-width);
	height: var(--office-command-large-height);
	padding: var(--office-space-0) var(--office-space-1);
	border: 0;
	white-space: normal;
	text-align: center;
	line-height: var(--office-line-height-tight);
}
:host([size='large']) .glyph {
	width: var(--office-command-large-icon);
	height: var(--office-command-large-icon);
}

/* Small ribbon command: icon and label in one row. */
:host([size='small']) button {
	justify-content: flex-start;
	min-width: 0;
	height: var(--office-control-height);
	min-height: var(--office-control-height);
	padding: 0 var(--office-space-1-5);
	border: 0;
	text-align: start;
}
:host([size='small']) .glyph {
	width: var(--office-command-small-icon);
	height: var(--office-command-small-icon);
}

/* Tall, label-less tool tiles (pens, erasers). */
:host([icon-only][tall]) button {
	min-width: var(--office-command-tall-min-width);
	height: var(--office-command-tall-height);
	padding: var(--office-space-1);
}
:host([icon-only][tall]) svg.glyph {
	width: var(--office-command-tall-icon);
	height: var(--office-command-tall-icon);
}
:host([icon-only][tall][active]) button {
	box-shadow: inset 0 0 0 var(--office-border-width) var(--office-accent);
}

@media (pointer: coarse), (max-width: 767px) {
	:host([size='small']) button {
		min-height: var(--office-target-size-touch);
	}
	:host([icon-only]) button {
		min-width: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	button {
		border-color: ButtonText;
		color: ButtonText;
		background: ButtonFace;
	}
	img.glyph,
	svg {
		color: ButtonText;
	}
	button:disabled {
		color: GrayText;
		border-color: GrayText;
	}
	button[aria-pressed='true'],
	button[aria-expanded='true'],
	:host([active]) button,
	:host([icon-only][tall][active]) button {
		/* No text backplate: it would paint Canvas behind the HighlightText label. */
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
		box-shadow: none;
	}
	button[aria-pressed='true'] svg,
	button[aria-expanded='true'] svg,
	:host([active]) button img.glyph,
	:host([active]) button svg {
		forced-color-adjust: none;
		color: HighlightText;
	}
}

/* See theme.ts. */
@media (forced-colors: active) {
	.badge {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
`,uo=e=>e===void 0?void 0:String(e),po=class extends S{static requestEvent="office-command";static idAttribute="command";static detailKey="command";static shadowRootOptions={..._.shadowRootOptions,delegatesFocus:!0};static styles=$(ho);static properties={disabled:x,pressed:He};static watched=["label","icon","icon-image","command","badge","caret","keyshortcuts","size","variant","active","tall","icon-only","expanded","title","aria-description"];constructor(){super(),this.disabled=!1}iconName(){return this.getAttribute("icon")}tooltip(e,t){return this.getAttribute("title")??(t?e:"")}showsCaret(){let e=this.getAttribute("caret");return e!==null&&e!=="false"}onKeydown(e){(e.key===" "||e.key==="Enter")&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.stopPropagation()}onClick(){let{requestEvent:e,idAttribute:t,detailKey:i}=this.constructor,o=this.getAttribute(t);!h(this.disabled)&&o&&this.fire(e,{[i]:o})}render(){let e=this.getAttribute("label")??"",t=this.getAttribute("icon-image"),i=t&&t.length<=2*1024*1024&&/^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i.test(t)?t:void 0,o=this.hasAttribute("icon-only"),r=this.getAttribute("badge")??"",a=this.getAttribute("expanded"),n=this.tooltip(e,o);return s`<button
			part="button"
			type="button"
			?disabled=${h(this.disabled)}
			title=${n||b}
			aria-label=${g(o&&e?e:void 0)}
			aria-description=${this.getAttribute("aria-description")??b}
			aria-keyshortcuts=${g(this.getAttribute("keyshortcuts")||void 0)}
			aria-pressed=${g(uo(this.pressed))}
			aria-expanded=${g(a===null?void 0:String(a!=="false"))}
			@click=${this.onClick}
			@keydown=${this.onKeydown}
			>${i?s`<img class="glyph" src=${i} alt="" />`:A(this.iconName())}<span
				class="label"
				?hidden=${o}
				>${e}${A("chevronDown","caret",!this.showsCaret())}</span
			><span class="badge" aria-hidden="true" ?hidden=${!r}>${r}</span></button
		>`}},bo=k("office-ui-button",()=>po),vo=`:host {
	display: inline-flex;
	flex: none;
	align-self: stretch;
}
.group {
	position: relative;
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	justify-content: space-between;
	min-height: var(--office-ribbon-group-height);
	padding: var(--office-ribbon-group-padding);
}
/* Office draws a hairline between groups; a product may stop it short of the top and bottom. */
.group::after {
	content: '';
	position: absolute;
	top: var(--office-ribbon-separator-inset);
	bottom: var(--office-ribbon-separator-inset);
	inset-inline-end: 0;
	width: var(--office-border-width);
	background: var(--office-ribbon-separator);
}
:host(:last-child) .group::after {
	content: none;
}
.row {
	display: flex;
	align-items: flex-start;
	gap: var(--office-space-1);
	flex: 1;
}
/* One-line groups centre their commands on the whole group box. */
:host([data-compact-row]) .row {
	align-items: center;
}
/* Several small drop-down galleries stack in columns of three. A grid, not a wrapping flex column:
   Safari and Firefox size a column-wrap flex container as one column wide, so the later columns
   spilled over the next group there. */
:host([data-stack]) .row {
	display: grid;
	grid-auto-flow: column;
	grid-template-rows: repeat(3, max-content);
	grid-auto-columns: max-content;
	align-content: start;
	justify-content: start;
	max-height: var(--office-ribbon-stack-max-height);
	gap: var(--office-space-0);
}
/* An inline gallery with several small drop-downs beside it: three rows, the gallery spans them. */
:host([data-stack-beside]) .row {
	display: grid;
	grid-auto-flow: column;
	grid-template-rows: repeat(3, auto);
	align-items: center;
	gap: var(--office-space-0) var(--office-space-1);
}
:host([data-stack-beside]) ::slotted([data-stack-span]) {
	grid-row: 1 / span 3;
}
/* Small commands three to a column (PowerPoint's Arrange group). A product sets \`data-stack-small\`
   and flattens the wrappers around its buttons; the group's own measuring never touches it. */
:host([data-stack-small]:not([data-collapsed])) .row {
	display: grid;
	grid-auto-flow: column;
	grid-template-rows: repeat(3, minmax(var(--office-control-height), auto));
	grid-auto-columns: max-content;
	align-items: center;
	align-content: center;
	justify-items: start;
	gap: var(--office-border-width) var(--office-space-0);
}
::slotted(*) {
	flex-shrink: 0;
}
.foot {
	position: relative;
	display: flex;
	align-items: center;
	justify-content: center;
	padding: var(--office-ribbon-caption-padding);
}
.caption {
	color: var(--office-muted-foreground);
	font-size: var(--office-ribbon-caption-size);
	line-height: var(--office-ribbon-caption-line-height);
	text-align: center;
	white-space: nowrap;
}
.launcher {
	position: absolute;
	inset-inline-end: var(--office-launcher-inset-end);
	bottom: var(--office-launcher-inset-bottom);
	display: inline-grid;
	place-items: center;
	width: var(--office-launcher-width);
	height: var(--office-launcher-height);
	padding: 0;
	border: 0;
	border-radius: var(--office-radius-xs);
	background: transparent;
	color: var(--office-muted-foreground);
	cursor: pointer;
}
.launcher:hover:not(:disabled) {
	background: var(--office-surface);
	color: var(--office-foreground);
}
.launcher:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
}
.launcher:disabled {
	opacity: 0.45;
	cursor: not-allowed;
}
.launcher[hidden] {
	display: none;
}
.launcher svg {
	width: var(--office-icon-size-xs);
	height: var(--office-icon-size-xs);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}

/* Collapsed (narrow window): the group is one button; its commands open in a popup. */
.face {
	display: none;
}
:host([data-collapsed]) .face {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: flex-start;
	gap: var(--office-space-0);
	min-width: var(--office-collapsed-group-min-width);
	min-height: var(--office-command-large-height);
	padding: var(--office-space-0) var(--office-space-1-5);
	border: 0;
	border-radius: var(--office-radius);
	background: transparent;
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size-sm);
	cursor: pointer;
}
.face > span {
	min-inline-size: min-content;
	max-inline-size: var(--office-collapsed-group-label-max);
	line-height: 1.15;
	white-space: normal;
	text-wrap: balance;
	overflow-wrap: normal;
	word-break: keep-all;
}
:host([data-collapsed]) .face:hover,
:host([data-open]) .face {
	background: var(--office-selected);
}
.face:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
.face svg {
	flex: none;
	width: var(--office-command-large-icon);
	height: var(--office-command-large-icon);
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
	color: var(--office-command-icon-color);
}
.face svg.chev {
	width: var(--office-icon-size-xs);
	height: var(--office-icon-size-xs);
	color: currentColor;
}
:host([data-collapsed]) .foot,
:host([data-collapsed]) .row {
	display: none;
}
:host([data-collapsed][data-open]) .row {
	display: flex;
	flex-wrap: wrap;
	position: fixed;
	/* In the top layer (see updated()) the UA's popover inset and margin would centre it. */
	inset: auto;
	margin: 0;
	overflow: visible;
	top: var(--office-ribbon-collapse-y);
	left: var(--office-ribbon-collapse-x);
	z-index: var(--office-z-popover);
	box-sizing: border-box;
	max-width: calc(100vw - 2 * var(--office-space-2));
	padding: var(--office-space-2);
	background: var(--office-popover);
	color: var(--office-popover-foreground);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--_office-look-menu-radius, var(--office-radius-md));
	box-shadow: var(--_office-look-menu-shadow, var(--office-shadow));
}

@media (forced-colors: active) {
	.group::after {
		background: CanvasText;
	}
	.caption,
	.launcher {
		color: CanvasText;
	}
	:host([data-collapsed][data-open]) .row {
		border-color: CanvasText;
	}
}
`,go=e=>e.split(/(?<=\/)/u).map((t,i)=>i?s`<wbr />${t}`:t);function mo(e,t,i){let o=e.ownerDocument.defaultView?.getComputedStyle(e).getPropertyValue(t).trim(),r=o?.endsWith("px")?parseFloat(o):NaN;return Number.isFinite(r)?r:i}var wo=class extends S{static launcherEvent="office-command";static collapseEvent="office-ribbon-collapse-toggle";static styles=$(vo);static watched=["label","launcher","launcher-label","launcher-disabled","icon","data-open"];observer;launcherDetail(){let e=this.getAttribute("launcher");return e?{command:e}:null}iconName(){return this.getAttribute("icon")??"grid"}connectedCallback(){super.connectedCallback(),this.observe()}disconnectedCallback(){super.disconnectedCallback(),this.observer?.disconnect()}observe(){if(this.observer?.disconnect(),!this.isConnected)return;let e=this.ownerDocument.defaultView?.ResizeObserver;e&&(this.observer??=new e(()=>this.measure()));let t=this.renderRoot.querySelector("slot");for(let i of t?.assignedElements()??[])this.observer?.observe(i);this.measure()}measure(){let e=[...this.children],t=e.filter(a=>{let n=a.matches('[mode="dropdown"]')?a:a.querySelector('[mode="dropdown"]');return n!==null&&!n.hasAttribute("data-command-large")});this.toggleAttribute("data-stack",t.length>1&&t.length===e.length);let i=e.filter(a=>a.matches('[mode="inline"]')||a.querySelector('[mode="inline"]')!==null),o=i.length>0&&t.length>1&&t.length+i.length===e.length;this.toggleAttribute("data-stack-beside",o);for(let a of e)a.toggleAttribute("data-stack-span",o&&i.includes(a));let r=Math.max(0,...e.map(a=>a.getBoundingClientRect().height));r>0&&this.toggleAttribute("data-compact-row",r<=mo(this,"--office-ribbon-compact-row-max",36))}onLauncher(){if(this.hasAttribute("launcher-disabled"))return;let e=this.launcherDetail();e&&this.fire(this.constructor.launcherEvent,e)}onFace(){this.fire(this.constructor.collapseEvent,void 0)}updated(){let e=this.renderRoot.querySelector(".row");if(!e||typeof e.showPopover!="function")return;let t=this.hasAttribute("data-open")&&this.hasAttribute("data-collapsed");t&&!e.matches(":popover-open")?(e.popover="manual",e.showPopover()):!t&&e.hasAttribute("popover")&&(e.matches(":popover-open")&&e.hidePopover(),e.removeAttribute("popover"))}willUpdate(){this.setAttribute("role","group"),this.setAttribute("aria-label",this.getAttribute("label")??"")}render(){let e=this.getAttribute("label")??"",t=this.getAttribute("launcher-label")??`${e} options`;return s`
			<div class="group">
				<button
					class="face"
					type="button"
					aria-haspopup="true"
					aria-label=${e}
					aria-expanded=${String(this.hasAttribute("data-open"))}
					title=${e}
					@click=${this.onFace}
					>${A(this.iconName(),"face-icon")}<span>${go(e)}</span>${A("chevronDown","chev")}</button
				>
				<div class="row">
					<slot @slotchange=${this.observe}></slot>
				</div>
				<div class="foot">
					<span class="caption">${e}</span>
					<button
						class="launcher"
						type="button"
						aria-label=${t}
						title=${t}
						?hidden=${!this.hasAttribute("launcher")}
						?disabled=${this.hasAttribute("launcher-disabled")}
						@click=${this.onLauncher}
						>${A("launcher","launcher-icon")}</button
					>
				</div>
			</div>
		`}},yo=k("office-ui-ribbon-group",()=>wo),xo=`/* Fill the ribbon row as a group does, so a group's caption keeps its place inside a section. */
:host {
	display: inline-flex;
	align-self: stretch;
	align-items: stretch;
}
::slotted(*) {
	flex: none;
}
`,ko={display:"flex",flexDirection:"column",gap:D("--office-space-0")};function bt(e,t,i){i===void 0?e.removeAttribute(t):e.setAttribute(t,String(i))}function $o(e,t,i){e.setAttribute(i,t.id),e.setAttribute("label",t.label),e.setAttribute("title",t.title??t.label),e.setAttribute("icon",t.icon),t.badge?e.setAttribute("badge",String(t.badge)):e.removeAttribute("badge"),t.size&&e.setAttribute("size",t.size);for(let o of["disabled","active","compact","hidden","caret"])e.toggleAttribute(o,t[o]===!0);bt(e,"pressed",t.pressed),bt(e,"expanded",t.expanded)}var So=class extends S{static styles=$(xo);static groupTag="office-ui-ribbon-group";static commandTag="office-ui-button";static groupIdAttribute="data-ribbon-group";static commandIdAttribute="command";#t=[];#e=new Map;#i=new Map;render(){return s`<slot></slot>`}get groups(){return this.#t}set groups(e){this.#t=e??[],this.#o()}connectedCallback(){super.connectedCallback(),this.#o()}#o(){let e=this.constructor,t=this.ownerDocument,i=this.#t,o=new Set(i.map(a=>a.id)),r=new Set(i.flatMap(a=>a.commands.map(n=>n.id)));for(let[a,n]of this.#i)r.has(a)||(n.remove(),this.#i.delete(a));for(let[a,n]of this.#e)o.has(a)||(n.el.remove(),this.#e.delete(a));for(let[a,n]of i.entries()){let c=this.#e.get(n.id);c||(c={el:t.createElement(e.groupTag),columns:new Map},this.#e.set(n.id,c)),c.el.setAttribute(e.groupIdAttribute,n.id),c.el.setAttribute("label",n.label),this.children[a]!==c.el&&this.insertBefore(c.el,this.children[a]??null);let f=new Map;for(let l of n.commands){let d=c.el;if(l.column!==void 0){let p=c.columns.get(l.column);p||(p=t.createElement("div"),Object.assign(p.style,ko),c.columns.set(l.column,p),c.el.append(p)),d=p}let u=this.#i.get(l.id);u||(u=t.createElement(e.commandTag),this.#i.set(l.id,u)),$o(u,l,e.commandIdAttribute);let m=f.get(d)??0;d.children[m]!==u&&d.insertBefore(u,d.children[m]??null),f.set(d,m+1)}}}},ds=k("office-ui-ribbon-section",()=>So,[yo,bo]),zo=`:host {
	display: block;
	position: relative;
	box-sizing: border-box;
	background: var(--office-background);
	color: var(--office-muted-foreground);
	overflow: hidden;
	font-size: var(--office-font-size-3xs);
	font-family: var(--office-font);
}
:host(:not([orientation='vertical'])) {
	height: var(--office-ruler-size);
	border-bottom: var(--office-border-width) solid var(--office-border);
}
:host([orientation='vertical']) {
	width: var(--office-ruler-size);
	border-inline-end: var(--office-border-width) solid var(--office-border);
}
canvas {
	position: relative;
	display: block;
	width: 100%;
	height: 100%;
}
.margin {
	position: absolute;
	top: 0;
	bottom: 0;
	background: var(--office-selected);
}
:host([orientation='vertical']) .margin {
	top: auto;
	bottom: auto;
	left: 0;
	right: 0;
}
.marker {
	position: absolute;
	z-index: 1;
	width: 0;
	height: 0;
	margin-left: calc(var(--office-space-1) * -1);
	border-right: var(--office-space-1) solid transparent;
	border-left: var(--office-space-1) solid transparent;
	cursor: ew-resize;
	touch-action: none;
	pointer-events: auto;
}
.marker::after {
	content: '';
	position: absolute;
	inset: calc(var(--office-space-1-5) * -1);
	margin-left: calc(var(--office-space-1) * -1);
}
.marker.top {
	top: var(--office-space-px);
	border-top: var(--office-space-1-5) solid var(--office-accent);
}
.marker.bottom {
	bottom: var(--office-space-px);
	border-bottom: var(--office-space-1-5) solid var(--office-accent);
}
:host([orientation='vertical']) .marker {
	margin-top: calc(var(--office-space-1) * -1);
	margin-left: 0;
	border: 0;
	border-top: var(--office-space-1) solid transparent;
	border-bottom: var(--office-space-1) solid transparent;
	cursor: ns-resize;
}
:host([orientation='vertical']) .marker.top {
	top: auto;
	left: var(--office-space-px);
	border-left: var(--office-space-1-5) solid var(--office-accent);
}
:host([orientation='vertical']) .marker.bottom {
	right: var(--office-space-px);
	bottom: auto;
	border-right: var(--office-space-1-5) solid var(--office-accent);
}
`;function Ao(e){return e>=192?16:e>=96?8:e>=48?4:2}var Co=class extends S{static styles=$(zo);static properties={orientation:{type:String,reflect:!0},origin:{type:Number},scale:{type:Number},direction:{type:String},density:{type:Number},extent:{type:Number},marginStart:{type:Number},marginEnd:{type:Number},zoom:{type:Number},labelsWithinMargins:{type:Boolean},label:{type:String},markers:{attribute:!1}};frame=0;zoomApplied=!1;observer;constructor(){super(),this.orientation="",this.origin=0,this.scale=96,this.direction="",this.density=1,this.extent=0,this.marginStart=0,this.marginEnd=0,this.zoom=1,this.labelsWithinMargins=!1,this.label="",this.markers=[]}connectedCallback(){super.connectedCallback();let e=this.ownerDocument.defaultView?.ResizeObserver;this.observer=e?new e(()=>this.schedule()):void 0,this.observer?.observe(this),this.schedule()}disconnectedCallback(){super.disconnectedCallback(),this.observer?.disconnect(),this.frame&&this.ownerDocument.defaultView?.cancelAnimationFrame?.(this.frame),this.frame=0}schedule(){if(this.frame||!this.isConnected)return;let e=this.ownerDocument.defaultView;this.frame=e?.requestAnimationFrame?.(()=>this.draw())??0,this.frame||this.draw()}willUpdate(){this.label?(this.removeAttribute("aria-hidden"),this.setAttribute("role","img"),this.setAttribute("aria-label",this.label)):(this.setAttribute("aria-hidden","true"),this.getAttribute("role")==="img"&&this.removeAttribute("role"),this.removeAttribute("aria-label"))}updated(){this.extent>0&&this.style.setProperty(this.orientation==="vertical"?"height":"width",`${this.extent}px`),this.zoom!==1&&this.zoom>0?(this.style.setProperty("zoom",String(this.zoom)),this.zoomApplied=!0):this.zoomApplied&&(this.style.removeProperty("zoom"),this.zoomApplied=!1),this.schedule()}get zoomFactor(){return this.zoom>0?this.zoom:1}pointerPosition(e){let t=this.getBoundingClientRect();return(this.orientation==="vertical"?e.clientY-t.top:e.clientX-t.left)/this.zoomFactor}emit(e,t){this.dispatchEvent(new CustomEvent(e,{detail:t,bubbles:!0,composed:!0}))}dragMarker(e,t){if(e.button!==0)return;e.preventDefault();let i=e.currentTarget;i.setPointerCapture?.(e.pointerId);let o=a=>this.emit("ruler-marker-move",{name:t,position:this.pointerPosition(a)}),r=a=>{i.removeEventListener("pointermove",o),i.removeEventListener("pointerup",r),i.removeEventListener("pointercancel",r),this.emit(a.type==="pointerup"?"ruler-marker-commit":"ruler-marker-cancel",{name:t,position:this.pointerPosition(a)})};i.addEventListener("pointermove",o),i.addEventListener("pointerup",r),i.addEventListener("pointercancel",r)}draw(){this.frame=0;let e=this.renderRoot.querySelector("canvas");if(!e)return;let t=this.ownerDocument.defaultView,i=this.orientation==="vertical",o=this.direction==="reverse",r=this.getBoundingClientRect(),a=(i?this.offsetHeight:this.offsetWidth)||(i?r.height:r.width),n=(i?this.offsetWidth||r.width:this.offsetHeight||r.height)||parseFloat(j["--office-ruler-size"]),c=(t?.devicePixelRatio??1)*this.zoomFactor;e.width=Math.max(1,Math.round((i?n:a)*c)),e.height=Math.max(1,Math.round((i?a:n)*c));let f=e.getContext?.("2d");if(!f||!a)return;f.scale(c,c);let l=t?.getComputedStyle(this),d=l?.color||j["--office-muted-foreground"];f.strokeStyle=d,f.fillStyle=d,f.lineWidth=1,f.font=`${l?.fontSize||j["--office-font-size-3xs"]} ${l?.fontFamily||j["--office-font"]}`;let u=Number.isFinite(this.origin)?this.origin:0,m=Math.max(1,Number.isFinite(this.scale)?this.scale:96),p=this.density>0&&this.density<=1?this.density:1,y=Math.max(1,Math.round(Ao(m)*p)),w=m/y,T=o?-1:1,v=(0-u)/(T*w),z=(a-u)/(T*w),C=Math.floor(Math.min(v,z))-1,q=Math.ceil(Math.max(v,z))+1;f.beginPath();for(let P=C;P<=q;P++){let E=Math.round(u+T*P*w)+.5,L=P%y===0?n:P%(y/2)===0?n*.5:n*.3;if(i?(f.moveTo(n,E),f.lineTo(n-L,E)):(f.moveTo(E,n),f.lineTo(E,n-L)),P%y!==0||this.labelsWithinMargins&&(P<0||E<this.marginStart||E>a-this.marginEnd))continue;let H=String(P/y);i?(f.save(),f.translate(9,E-2),f.rotate(-Math.PI/2),f.fillText(H,0,0),f.restore()):f.fillText(H,E+2,9)}f.stroke()}render(){let e=this.orientation==="vertical",t=(i,o)=>o>0?s`<div
						class="margin"
						data-margin=${i}
						style="${i==="start"?e?"top":"left":e?"bottom":"right"}:0;${e?"height":"width"}:${o}px"
					></div>`:b;return s`${t("start",this.marginStart)}${t("end",this.marginEnd)}<canvas
			></canvas>${this.markers.map(i=>s`<div
						class="marker ${i.edge==="top"?"top":"bottom"}"
						data-marker=${i.name}
						style="${e?"top":"left"}:${i.position}px"
						aria-label=${i.label??b}
						@pointerdown=${o=>this.dragMarker(o,i.name)}
					></div>`)}`}},fs=k("office-ui-ruler",()=>Co),At={displayName:"",avatarColor:"#6366f1"},ye=["#6366f1","#c2431f","#0891b2","#16a34a","#ca8a04","#db2777","#64748b"];var Eo=/^#[0-9a-f]{6}$/i;function To(e){let t=e&&typeof e=="object"?e:{},i=typeof t.displayName=="string"?t.displayName.trim().slice(0,64):"",o=typeof t.avatarColor=="string"&&Eo.test(t.avatarColor)?t.avatarColor:At.avatarColor,r=typeof t.initial=="string"&&t.initial.trim()?t.initial.trim().slice(0,2):void 0;return{displayName:i,avatarColor:o,...r?{initial:r}:{}}}function vt(e){return(e.initial??ee(e.displayName)).toUpperCase()}var Lo=`:host {
	display: block;
	font-family: var(--office-font);
	font-size: var(--office-font-size);
}
h2 {
	margin: 0 0 var(--office-space-3);
	font-size: var(--office-font-size-lg);
	font-weight: 600;
}
.who {
	display: flex;
	align-items: center;
	gap: var(--office-space-3);
	margin-bottom: var(--office-space-3);
}
.avatar {
	display: grid;
	place-items: center;
	width: var(--office-avatar-size);
	height: var(--office-avatar-size);
	border-radius: 50%;
	color: var(--office-accent-foreground);
	font-weight: var(--office-font-weight-bold);
	font-size: var(--office-font-size-xl);
	flex: none;
}
.name {
	font-size: var(--office-font-size-md);
	font-weight: 600;
}
.note {
	margin: var(--office-space-0) 0 0;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-sm);
}
label {
	display: grid;
	gap: var(--office-space-1);
	max-width: var(--office-account-field-width);
	margin-bottom: var(--office-space-3);
}
input {
	min-height: var(--office-field-height);
	box-sizing: border-box;
	padding: var(--office-space-0) var(--office-space-1-5);
	font: inherit;
	color: inherit;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-background);
}
.swatches {
	display: flex;
	flex-wrap: wrap;
	gap: var(--office-space-1-5);
	margin: var(--office-space-1) 0 var(--office-space-3);
}
.swatches button {
	width: var(--office-target-size);
	height: var(--office-target-size);
	padding: 0;
	border: var(--office-border-width-thick) solid transparent;
	border-radius: 50%;
	cursor: pointer;
}
.swatches button[aria-checked='true'] {
	border-color: var(--office-foreground);
	box-shadow: inset 0 0 0 var(--office-border-width-thick) var(--office-background);
}
.swatches button:focus-visible,
input:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(var(--office-focus-offset) / 2);
}
@media (forced-colors: active) {
	.swatches button {
		forced-color-adjust: none;
	}
}

/* Forced colours: selected, current and pressed states keep a system highlight. */
@media (forced-colors: active) {
	.swatches button[aria-checked='true'] {
		forced-color-adjust: none;
		border-color: Highlight;
		background: Highlight;
		color: HighlightText;
	}
}
img.avatar {
	object-fit: cover;
}
.actions {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--office-space-3);
	margin-bottom: var(--office-space-3);
}
.actions button {
	min-height: var(--office-field-height);
	font: inherit;
}
`,gt=e=>{try{return e&&new URL(e).protocol==="https:"?new URL(e).href:void 0}catch{return}},Do=class extends S{static styles=$(Lo);current={...At};static properties={hostProfile:{attribute:!1},hostLabels:{attribute:!1}};constructor(){super(),this.hostProfile=void 0,this.hostLabels={heading:"Account",manage:"Manage Account",signOut:"Sign Out"}}renderHost(e){let t=gt(e.avatarUrl),i=gt(e.manageUrl),o=this.hostLabels;return s`
			<h2>${o.heading}</h2>
			<div class="who" part="host-profile">
				${t?s`<img class="avatar" alt="" src=${t} referrerpolicy="no-referrer" />`:s`<div
								class="avatar"
								aria-hidden="true"
								style="background:${this.current.avatarColor}"
								>${vt({...this.current,displayName:e.name})}</div
							>`}
				<div>
					<div class="name">${e.name}</div>
					${e.email?s`<p class="note">${e.email}</p>`:""}
					${e.organization?s`<p class="note">${e.organization}</p>`:""}
				</div>
			</div>
			<div class="actions">
				${i?s`<a href=${i} target="_blank" rel="noopener noreferrer">${o.manage}</a>`:""}
				${e.canSignOut?s`<button type="button" @click=${()=>this.fire("office-account-sign-out",{})}
								>${o.signOut}</button
							>`:""}
			</div>
			<slot name="sign-in"></slot>
			<slot></slot>
		`}get profile(){return{...this.current}}set profile(e){this.current=To(e),this.requestUpdate("profile")}change(e){this.profile=e,this.fire("office-profile-change",{profile:this.profile})}onSwatchKey(e){let t={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[e.key];if(!t)return;e.preventDefault();let i=ye,o=Math.max(0,i.indexOf(this.current.avatarColor)),r=i[(o+t+i.length)%i.length];this.change({...this.current,avatarColor:r}),this.renderRoot.querySelector(`[data-color="${r}"]`)?.focus()}render(){if(this.hostProfile)return this.renderHost(this.hostProfile);let{displayName:e,avatarColor:t}=this.current,i=ye.includes(t);return s`
			<h2>User Information</h2>
			<div class="who">
				<div class="avatar" aria-hidden="true" style="background:${t}"
					>${vt(this.current)}</div
				>
				<div>
					<div class="name">${e||"No display name"}</div>
					<p class="note">Stored on this device only. Never sent anywhere.</p>
				</div>
			</div>
			<label>
				Display name
				<input
					type="text"
					maxlength="64"
					autocomplete="name"
					.value=${e}
					@change=${o=>this.change({...this.current,displayName:o.target.value.trim()})}
				/>
			</label>
			<div id="color-label">Avatar colour</div>
			<div
				class="swatches"
				role="radiogroup"
				aria-labelledby="color-label"
				@keydown=${this.onSwatchKey}
			>
				${ye.map((o,r)=>{let a=o===t;return s`<button
						type="button"
						role="radio"
						aria-label=${o}
						aria-checked=${String(a)}
						tabindex=${a||!i&&r===0?0:-1}
						data-color=${o}
						style="background:${o}"
						@click=${()=>this.change({...this.current,avatarColor:o})}
					></button>`})}
			</div>
			<slot name="sign-in"></slot>
			<slot></slot>
		`}},hs=k("office-ui-account",()=>Do),Oo=`:host {
	display: inline-flex;
	width: 1em;
	height: 1em;
}
svg {
	width: 1em;
	height: 1em;
	fill: none;
	stroke: currentColor;
	stroke-width: 1.5;
	stroke-linecap: round;
	stroke-linejoin: round;
}
`,Po=class extends S{static styles=$(Oo);static properties={name:{type:String},label:{type:String}};constructor(){super(),this.name="",this.label=""}willUpdate(){this.label?(this.setAttribute("role","img"),this.setAttribute("aria-label",this.label),this.removeAttribute("aria-hidden")):(this.removeAttribute("role"),this.removeAttribute("aria-label"),this.setAttribute("aria-hidden","true"))}render(){return A(this.name,"icon")}},us=k("office-ui-icon",()=>Po),Mo=`:host {
	display: inline-flex;
	align-items: center;
	min-width: 0;
	font-family: var(--office-font);
}
.field {
	display: flex;
	align-items: center;
	gap: var(--office-space-1-5);
	width: 100%;
	min-width: 0;
	height: var(--office-target-size);
	padding: 0 var(--office-space-2);
	box-sizing: border-box;
	border: var(--office-border-width) solid var(--office-field-border);
	border-radius: var(--office-radius);
	color: var(--office-muted-foreground);
}
.field:hover,
.field:focus-within {
	background: var(--office-background);
}
.field:focus-within {
	border-color: var(--office-field-border-focus);
	/* A hairline border's new colour never reaches 3:1 against the colour it replaces
	   (WCAG 1.4.11), so the box carries the shared ring. Inset: the field fills its own box. */
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
input {
	flex: 1;
	min-width: 0;
	border: 0;
	outline: 0;
	background: transparent;
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size);
}
svg {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	flex: none;
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
ul {
	position: fixed;
	inset: auto;
	margin: 0;
	padding: var(--office-space-1);
	min-width: var(--office-search-popup-min-width);
	max-height: var(--office-search-popup-max-height);
	overflow: auto;
	box-sizing: border-box;
	list-style: none;
	background: var(--office-background);
	color: var(--office-foreground);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--_office-look-menu-radius, var(--office-radius));
	box-shadow: var(--_office-look-menu-shadow, var(--office-shadow));
	font-size: var(--office-font-size-sm);
}
ul[hidden] {
	display: none;
}
li {
	display: flex;
	flex-direction: column;
	justify-content: center;
	min-height: var(--office-target-size);
	padding: var(--office-space-0) var(--office-space-2-5);
	border-radius: var(--office-radius-sm);
	cursor: pointer;
}
li[data-active] {
	background: var(--office-surface);
}
li[aria-disabled='true'] {
	cursor: not-allowed;
	color: var(--office-muted-foreground);
}
li small {
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-xs);
}
li.empty {
	cursor: default;
	color: var(--office-muted-foreground);
}

@media (forced-colors: active) {
	.field,
	ul {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	li[data-active] {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
}
`,Ro=0,qo=class extends S{static shadowRootOptions={..._.shadowRootOptions,delegatesFocus:!0};static styles=$(Mo);static properties={placeholder:{type:String},label:{type:String},limit:{type:String},found:{state:!0},active:{state:!0},isOpen:{state:!0}};items=[];uid=`office-command-search-${++Ro}`;constructor(){super(),this.placeholder=null,this.label=null,this.limit=null,this.found=[],this.active=-1,this.isOpen=!1}get commands(){return this.items.map(e=>({...e}))}set commands(e){this.items=(Array.isArray(e)?e:[]).filter(t=>t&&typeof t.id=="string").map(t=>({...t,label:String(t.label??"")})),this.isOpen&&this.search()}disconnectedCallback(){super.disconnectedCallback(),this.hide()}get input(){return this.renderRoot.querySelector("input")}get list(){return this.renderRoot.querySelector("ul")}search(){let e=(this.input?.value??"").trim().toLowerCase();if(!e)return this.hide();let t=Math.max(1,Number(this.limit)||8),i=o=>(o.disabled?2:0)+(o.label.toLowerCase().startsWith(e)?0:1);this.found=this.items.map((o,r)=>({item:o,order:r})).filter(({item:o})=>`${o.label} ${o.keywords??""} ${o.description??""}`.toLowerCase().includes(e)).sort((o,r)=>i(o.item)-i(r.item)||o.order-r.order).map(({item:o})=>o).slice(0,t),this.active=this.found.findIndex(o=>!o.disabled),this.isOpen=!0}hide(){this.isOpen=!1}move(e){let t=this.found.map((o,r)=>o.disabled?-1:r).filter(o=>o>=0);if(!t.length)return;let i=t.indexOf(this.active);this.active=t[(i+e+t.length)%t.length]}choose(e){let t=this.found[e];!t||t.disabled||(this.input&&(this.input.value=""),this.hide(),this.fire("office-command",{command:t.id}))}onKey(e){e.key==="ArrowDown"||e.key==="ArrowUp"?(e.preventDefault(),this.isOpen?this.move(e.key==="ArrowDown"?1:-1):this.search()):e.key==="Enter"?(e.preventDefault(),this.choose(this.active)):e.key==="Escape"&&(e.preventDefault(),e.stopPropagation(),this.isOpen?this.hide():this.input&&(this.input.value=""))}updated(e){let t=this.list;if(!(!t||!e.has("isOpen"))){if(this.isOpen){let i=this.input?.getBoundingClientRect();i&&(t.style.left=`${Math.round(i.left)}px`,t.style.top=`${Math.round(i.bottom+4)}px`),t.hasAttribute("popover")&&!t.matches(":popover-open")&&t.showPopover?.()}else if(t.hasAttribute("popover"))try{t.hidePopover?.()}catch{}}}optionTemplates(){return this.found.length?this.found.map((e,t)=>{let i=e.disabled?e.title??"Not available":e.description;return s`<li
				id="${this.uid}-${t}"
				data-index=${t}
				role="option"
				aria-selected=${String(t===this.active)}
				aria-disabled=${g(e.disabled?"true":void 0)}
				?data-active=${t===this.active}
				><span>${e.label}</span>${i?s`<small>${i}</small>`:""}</li
			>`}):s`<li class="empty" role="option" aria-disabled="true">No matching commands</li>`}render(){let e=this.placeholder??"Tell me what you want to do",t=typeof HTMLElement.prototype.showPopover=="function",i=this.isOpen&&this.found.length&&this.active>=0?`${this.uid}-${this.active}`:void 0;return s`
			<div class="field">
				${A("search","icon")}
				<input
					type="search"
					autocomplete="off"
					spellcheck="false"
					role="combobox"
					aria-autocomplete="list"
					aria-expanded=${String(this.isOpen)}
					aria-controls="${this.uid}-list"
					aria-label=${this.label??e}
					aria-activedescendant=${g(i)}
					placeholder=${e}
					@input=${this.search}
					@keydown=${this.onKey}
					@blur=${this.hide}
				/>
			</div>
			<ul
				id="${this.uid}-list"
				role="listbox"
				popover=${g(t?"manual":void 0)}
				?hidden=${!t&&!this.isOpen}
				@pointerdown=${o=>o.preventDefault()}
				@click=${o=>{let r=o.target.closest("li[data-index]");r&&this.choose(Number(r.dataset.index))}}
				>${this.isOpen?this.optionTemplates():""}</ul
			>
		`}},ps=k("office-ui-command-search",()=>qo),Io=`:host {
	display: contents;
}
:host([data-controlled]) {
	display: block;
	position: fixed;
	z-index: var(--office-z-popover);
	color: var(--office-popover-foreground);
	font: var(--office-font-size-sm) / var(--office-line-height) var(--office-font);
}
:host([data-controlled][hidden]) {
	display: none;
}

/* Children mode: a popover panel around the slotted menu items. */
.panel {
	position: fixed;
	inset: auto;
	margin: 0;
	min-width: var(--office-context-menu-min-width);
	padding: var(--office-space-1);
	box-sizing: border-box;
	background: var(--office-background);
	color: var(--office-foreground);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--_office-look-menu-radius, var(--office-radius));
	box-shadow: var(--_office-look-menu-shadow, var(--office-shadow));
	font-family: var(--office-font);
}
.panel[hidden] {
	display: none;
}

/* Controlled mode: the host is the fixed box; rows are drawn here from \`state\`. */
.menu {
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	min-width: var(--office-menu-min-width);
	max-height: calc(100vh - 2 * var(--office-space-2));
	overflow-y: auto;
	padding: var(--office-space-1-5) 0;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--_office-look-menu-radius, var(--office-radius-md));
	background: var(--office-popover);
	color: inherit;
	box-shadow: var(--_office-look-menu-shadow, var(--office-shadow-lg));
	-webkit-user-select: none;
	user-select: none;
}
.menu:focus {
	outline: none;
}
.item {
	box-sizing: border-box;
	display: flex;
	align-items: center;
	gap: var(--office-space-1-5);
	width: 100%;
	min-height: var(--office-field-height);
	padding: var(--office-space-1-5) var(--office-space-3);
	border: 0;
	background: transparent;
	color: inherit;
	font: inherit;
	text-align: start;
	white-space: nowrap;
	cursor: pointer;
}
.item:hover:not(:disabled),
.item:focus:not(:disabled) {
	background: var(--office-selected);
	outline: none;
}
.item:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
}
.item:disabled {
	opacity: 0.45;
	cursor: default;
}
.item.danger {
	color: var(--office-danger);
}
.item svg {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	flex: none;
	fill: none;
	stroke: currentColor;
	stroke-width: var(--office-icon-stroke);
	stroke-linecap: round;
	stroke-linejoin: round;
}
.check {
	flex: none;
	width: var(--office-icon-size);
	text-align: center;
}
.shortcut {
	margin-inline-start: auto;
	padding-inline-start: var(--office-space-4);
	color: var(--office-muted-foreground);
}
.separator {
	height: var(--office-border-width);
	margin: var(--office-space-1) 0;
	background: var(--office-border);
}
.heading {
	padding: var(--office-space-1-5) var(--office-space-3) var(--office-space-0);
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-2xs);
	font-weight: var(--office-font-weight-bold);
	letter-spacing: 0.06em;
	text-transform: uppercase;
}

@media (pointer: coarse) {
	.item {
		min-height: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	.panel,
	.menu {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
		box-shadow: none;
	}
	.item,
	.item.danger {
		color: CanvasText;
	}
	.item:disabled {
		color: GrayText;
		opacity: 1;
	}
	.item:hover:not(:disabled),
	.item:focus:not(:disabled) {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
	.separator {
		background: CanvasText;
	}
	.heading {
		color: CanvasText;
	}
}
`,_o="office-ui-menu-item:not([disabled]):not([hidden])",Uo=700,V=new WeakMap,Ho=(e,t)=>JSON.stringify(e)!==JSON.stringify(t),Fo=class extends S{static requestEvent="office-menu-request";static closeEvent="office-menu-close";static markerPattern=/^data-[a-z0-9-]+$/;static styles=$(Io);static properties={label:{type:String},open:{attribute:"data-open",...x}};model=st;controlled=!1;returnFocus=null;outside;active=-1;focused=!1;query="";queryTimer;markers=[];listening=!1;opener=null;constructor(){super(),this.label=null,this.open=!1,this.addEventListener("office-command",()=>this.close())}get panel(){return this.renderRoot.querySelector(".panel")}get rows(){return[...this.renderRoot.querySelectorAll(".item")]}config(){return this.constructor}connectedCallback(){let e=this.hasUpdated;this.controlled&&(this.opener=this.deepActive()),super.connectedCallback(),this.controlled&&e&&this.settle()}disconnectedCallback(){if(super.disconnectedCallback(),this.close(),!this.controlled)return;this.stopListening(),clearTimeout(this.queryTimer),this.focused=!1;let e=this.opener;this.opener=null;let t=this.ownerDocument.activeElement;e?.isConnected&&(!t||t===this.ownerDocument.body)&&e.focus({preventScroll:!0})}typeAhead(e,t,i){return this.query+=i,clearTimeout(this.queryTimer),this.queryTimer=setTimeout(()=>this.query="",Uo),nt(e,t,this.query)}isTypeAhead(e){return e.key.length===1&&e.key!==" "&&!e.ctrlKey&&!e.metaKey&&!e.altKey}items(){return[...this.querySelectorAll(_o)]}openAt(e,t,i=this.deepActive()){let o=this.ownerDocument,r=this.panel;if(!r)return;this.returnFocus=i,r.hasAttribute("popover")?this.open||r.showPopover?.():(this.outside??=f=>{f.composedPath().includes(this)||this.close()},o.addEventListener("pointerdown",this.outside,!0)),this.open=!0;let a=o.defaultView,{left:n,top:c}=me({x:e,y:t,width:r.offsetWidth,height:r.offsetHeight,viewportWidth:a?.innerWidth??e,viewportHeight:a?.innerHeight??t,margin:4});r.style.left=`${Math.round(n)}px`,r.style.top=`${Math.round(c)}px`,this.items()[0]?.focus()}close(){if(!this.open)return;let e=this.panel;if(e?.hasAttribute("popover"))try{e.hidePopover?.()}catch{}this.closed(!0)}closed(e){this.open&&(this.open=!1,this.outside&&this.ownerDocument.removeEventListener("pointerdown",this.outside,!0),e&&this.returnFocus?.focus?.(),this.returnFocus=null)}onChildKey(e){let t=this.items(),i=t.findIndex(r=>r===e.target||r.contains(e.target)),o=r=>{e.preventDefault(),t[(r+t.length)%t.length]?.focus()};if(e.key==="ArrowDown")o(i+1);else if(e.key==="ArrowUp")o(i-1);else if(e.key==="Home")o(0);else if(e.key==="End")o(t.length-1);else if(e.key==="Escape"||e.key==="Tab")e.key==="Escape"&&e.preventDefault(),this.close();else if(this.isTypeAhead(e)){let r=t.map(n=>({label:n.getAttribute("label")??n.textContent??""})),a=this.typeAhead(r,i,e.key);a>=0&&o(a)}}get state(){return this.model}set state(e){let t=this.model;this.model=e,this.controlled||(this.controlled=!0,this.toggleAttribute("data-controlled",!0),this.isConnected&&(this.opener=this.deepActive())),Ho(e,t)&&this.requestUpdate("state",t)}deepActive(){let e=this.ownerDocument.activeElement;for(;e?.shadowRoot?.activeElement;)e=e.shadowRoot.activeElement;return e instanceof HTMLElement&&e!==this.ownerDocument.body?e:null}willUpdate(e){if(this.controlled&&e.has("state")){let{items:t,markers:i,zIndex:o}=this.model;this.toggleAttribute("hidden",t.length===0),this.applyMarkers(i??[]),this.hostWrite(()=>{o!==void 0?this.style.zIndex=String(o):this.style.removeProperty("z-index")});let r=t[this.active];this.active=r&&!r.disabled?this.active:B(t,-1,1)}}updated(e){this.controlled&&e.has("state")&&this.settle()}settle(){let{items:e,autoFocus:t}=this.model;if(e.length===0){this.stopListening(),this.focused=!1;return}this.isConnected&&(this.place(),this.listen(),!this.focused&&t!==!1?(this.focused=!0,this.focusRow(B(e,-1,1))):this.focused&&this.active>=0&&this.rows[this.active]?.focus({preventScroll:!0}))}applyMarkers(e){for(let i of this.markers)this.removeAttribute(i);let t=this.config().markerPattern;this.markers=e.filter(i=>t.test(i));for(let i of this.markers)this.setAttribute(i,"true")}place(){let e=this.ownerDocument.defaultView;this.style.left=`${this.model.x}px`,this.style.top=`${this.model.y}px`;let t=this.getBoundingClientRect(),{left:i,top:o}=me({x:this.model.x,y:this.model.y,width:t.width,height:t.height,viewportWidth:e?.innerWidth??t.right,viewportHeight:e?.innerHeight??t.bottom});this.style.left=`${i}px`,this.style.top=`${o}px`}focusRow(e){if(e<0)return;this.active=e;let t=this.rows;t.forEach((i,o)=>i.tabIndex=o===e?0:-1),t[e]?.focus({preventScroll:!0})}onRowKey(e){let t=this.model.items,i=-2;e.key==="ArrowDown"?i=B(t,this.active,1):e.key==="ArrowUp"?i=B(t,this.active,-1):e.key==="Home"?i=B(t,-1,1):e.key==="End"?i=B(t,t.length,-1):this.isTypeAhead(e)&&(i=this.typeAhead(t,this.active,e.key)),i!==-2&&(e.preventDefault(),this.focusRow(i))}onRowOver(e){let t=e.target?.closest("button"),i=t?this.rows.indexOf(t):-1;i>=0&&!t?.disabled&&i!==this.active&&this.focusRow(i)}dismiss(e){this.fire(this.config().closeEvent,{reason:e})}onDocumentKey=e=>{V.get(this.ownerDocument)?.at(-1)===this&&(e.key==="Escape"?(e.preventDefault(),e.stopPropagation(),this.dismiss("escape")):e.key==="Tab"&&this.dismiss("tab"))};onDocumentPointer=e=>{e.composedPath().includes(this)||this.dismiss("outside")};listen(){if(this.listening)return;this.listening=!0;let e=this.ownerDocument;V.set(e,[...V.get(e)??[],this]),e.addEventListener("keydown",this.onDocumentKey,!0),e.addEventListener("pointerdown",this.onDocumentPointer,!0)}stopListening(){if(!this.listening)return;this.listening=!1;let e=this.ownerDocument;V.set(e,(V.get(e)??[]).filter(t=>t!==this)),e.removeEventListener("keydown",this.onDocumentKey,!0),e.removeEventListener("pointerdown",this.onDocumentPointer,!0)}row(e,t){let i=e.checked!==void 0;return s`<button
			type="button"
			class=${e.danger?"item danger":"item"}
			data-item-id=${e.id}
			title=${g(e.title)}
			aria-keyshortcuts=${g(e.shortcut)}
			role=${i?"menuitemcheckbox":"menuitem"}
			aria-checked=${g(i?String(e.checked):void 0)}
			aria-disabled=${g(e.disabled?"true":void 0)}
			tabindex=${t===this.active?0:-1}
			?disabled=${!!e.disabled}
			@click=${()=>this.fire(this.config().requestEvent,{id:e.id})}
			>${i?s`<span class="check" aria-hidden="true">${e.checked?"\u2713":""}</span>`:""}${e.icon?A(e.icon,"icon"):""}${e.label}${e.shortcut?s`<span class="shortcut" aria-hidden="true">${e.shortcut}</span>`:""}</button
		>`}rowTemplates(){let e=[],t,i=()=>{t&&(e.push(s`<div role="group" aria-label=${t.heading}>
					<div class="heading" aria-hidden="true">${t.heading}</div>${t.rows}</div
				>`),t=void 0)};return this.model.items.forEach((o,r)=>{(o.separatorBefore||o.heading)&&i(),o.separatorBefore&&e.push(s`<div class="separator" role="separator"></div>`),o.heading&&(t={heading:o.heading,rows:[]}),(t?t.rows:e).push(this.row(o,r))}),i(),e}render(){if(this.controlled)return s`
				<div
					class="menu"
					role="menu"
					aria-orientation="vertical"
					aria-label=${this.model.label}
					tabindex="-1"
					?hidden=${this.model.items.length===0}
					@keydown=${this.onRowKey}
					@pointerover=${this.onRowOver}
					@contextmenu=${t=>t.preventDefault()}
					>${this.rowTemplates()}</div
				>
			`;let e=typeof HTMLElement.prototype.showPopover=="function";return s`
			<div
				class="panel"
				role="menu"
				aria-label=${this.label??"Context menu"}
				popover=${g(e?"auto":void 0)}
				?hidden=${!e&&!h(this.open)}
				@toggle=${t=>t.newState==="closed"&&this.closed(!1)}
				@keydown=${this.onChildKey}
			>
				<slot></slot>
			</div>
		`}},bs=k("office-ui-context-menu",()=>Fo),No=`:host {
	display: block;
	height: var(--office-border-width);
	margin: var(--office-space-1) var(--office-space-1-5);
	background: var(--office-border);
}

@media (forced-colors: active) {
	:host {
		background: CanvasText;
	}
}
`,Bo=class extends S{static styles=$(No);willUpdate(){this.setAttribute("role","separator")}},vs=k("office-ui-menu-separator",()=>Bo);function Ko(e,t,i){let o=String(e.draft[t.key]??"").split(",").filter(Boolean),r=new Map(t.choices.map(u=>[u.value,u.label])),a=o.filter(u=>r.has(u)),n=t.choices.filter(u=>!o.includes(u.value)),c=u=>e.set(t.key,u.join(",")),f=u=>{if(!(u.currentTarget instanceof HTMLButtonElement))return;let m=u.currentTarget.parentElement?.querySelector("select");!m?.value||!r.has(m.value)||o.includes(m.value)||(c([...o,m.value]),m.disabled?m.closest(".ordered-list")?.querySelector("li:last-child button")?.focus():m.focus())},l=(u,m,p)=>{if(!p||!(u.currentTarget instanceof HTMLButtonElement))return;let y=u.currentTarget;c(o.map(w=>w===m?p:w===p?m:w)),y.focus()},d=(u,m)=>{if(!(u.currentTarget instanceof HTMLButtonElement))return;let p=u.currentTarget.closest(".ordered-list");c(o.filter(y=>y!==m)),p?.querySelector("select")?.focus()};return s`<div class="ordered-list" data-key=${t.key}>
		${a.length?s`<ol role="list" aria-label=${t.label}>
						${M(a,u=>u,(u,m)=>{let p=r.get(u)??u,y=w=>ze(w,{command:p});return s`<li>
									<span>${p}</span>
									<button
										type="button"
										aria-label=${y(t.moveUpLabel)}
										title=${y(t.moveUpLabel)}
										?disabled=${i}
										aria-disabled=${m===0?"true":"false"}
										@click=${w=>l(w,u,a[m-1])}
										>↑</button
									>
									<button
										type="button"
										aria-label=${y(t.moveDownLabel)}
										title=${y(t.moveDownLabel)}
										?disabled=${i}
										aria-disabled=${m===a.length-1?"true":"false"}
										@click=${w=>l(w,u,a[m+1])}
										>↓</button
									>
									<button
										type="button"
										aria-label=${y(t.removeLabel)}
										title=${y(t.removeLabel)}
										?disabled=${i}
										@click=${w=>d(w,u)}
										>×</button
									>
								</li>`})}
					</ol>`:s`<p class="desc">${t.emptyLabel}</p>`}
		<div class="row ordered-list-add">
			<label class="label" for=${`choices-${t.key}`}>${t.availableLabel}</label>
			<select id=${`choices-${t.key}`} ?disabled=${i||!n.length}>
				${M(n,u=>u.value,u=>s`<option value=${u.value}>${u.label}</option>`)}
			</select>
			<button type="button" ?disabled=${i||!n.length} @click=${f}
				>${t.addLabel}</button
			>
		</div>
	</div>`}function jo(e,t,i){let o=Number(e);return Number.isFinite(o)&&e.trim()!==""?Math.min(i,Math.max(t,o)):void 0}function Wo(e,t){let{draft:i}=e,o=i[t.key],r=!!(t.disabled||t.enabledBy&&i[t.enabledBy]!==!0);if(t.kind==="ordered-list")return Ko(e,t,r);let a=t.info?s`<span class="info" title=${t.info} role="img" aria-label=${t.info}>i</span>`:"",n=s`<span class="label">${t.label}${a}</span>`,c;if(t.kind==="toggle")c=s`${n}<input
				type="checkbox"
				.checked=${o===!0}
				?disabled=${r}
				@change=${f=>e.set(t.key,f.target.checked)}
			/>`;else if(t.kind==="select"){let f=String(o??t.choices[0]?.value??"");c=s`${n}<select
				aria-label=${t.label}
				?disabled=${r}
				@change=${l=>e.set(t.key,l.target.value)}
			>
				${t.choices.map(l=>s`<option value=${l.value} .selected=${l.value===f}
							>${l.label}</option
						>`)}
			</select>`}else t.kind==="number"?c=s`${n}<span class="number"
				><input
					type="number"
					min=${t.min}
					max=${t.max}
					step=${g(t.step?String(t.step):void 0)}
					aria-label=${t.label}
					.value=${o===void 0?"":String(o)}
					?disabled=${r}
					@change=${f=>{let l=f.target,d=jo(l.value,t.min,t.max);d===void 0?l.value=String(i[t.key]??""):(l.value=String(d),e.set(t.key,d))}}
				/>${t.unit?s`<span class="unit">${t.unit}</span>`:""}</span
			>`:c=s`${n}<input
				type="text"
				maxlength=${g(t.maxLength?String(t.maxLength):void 0)}
				aria-label=${t.label}
				.value=${o===void 0?"":String(o)}
				?disabled=${r}
				@input=${f=>e.set(t.key,f.target.value)}
			/>`;return s`<label
		class="row${t.indent?" indent":""}"
		data-key=${t.key}
		?data-disabled=${r}
		title=${g(t.disabled)}
		>${c}</label
	>`}var Vo=`:host {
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
`,Go={ok:"OK",cancel:"Cancel",reset:"Reset all options",categories:"Categories",close:"Close"},Yo=class extends S{static styles=$(Vo);static properties={open:x,live:x,customBody:{...x,attribute:"custom-body"},heading:{type:String},categories:{attribute:!1},defaults:{attribute:!1},labels:{attribute:!1},active:{state:!0}};committed={};draftValues={};constructor(){super(),this.open=!1,this.live=!1,this.customBody=!1,this.heading=null,this.categories=[],this.defaults=null,this.labels={},this.active=""}get draft(){return this.draftValues}get values(){return{...this.committed}}set values(e){this.committed={...e},(!h(this.open)||h(this.live))&&(this.draftValues={...e}),this.requestUpdate("values")}get category(){return this.active}set category(e){this.categories.some(t=>t.id===e)&&(this.active=e)}show(){this.open=!0}close(){let e=h(this.open);this.open=!1,e&&this.fire("office-options-cancel",{})}commit(){let e=Object.keys(this.draftValues).filter(t=>this.draftValues[t]!==this.committed[t]);this.committed={...this.draftValues},this.fire("office-options-change",{values:{...this.committed},changed:e}),this.open=!1}resetAll(){if(h(this.live)){this.fire("office-options-reset",{});return}this.draftValues={...this.draftValues,...this.defaults},this.requestUpdate()}onPaneKey(e){if(e.key!=="Tab")return;let t=e.composedPath()[0];t instanceof Node&&!this.renderRoot.contains(t)&&e.stopPropagation()}onNavKey(e){let t=[...this.renderRoot.querySelectorAll('nav [role="tab"]')],i=t.findIndex(a=>a.getAttribute("aria-selected")==="true"),o={ArrowDown:1,ArrowRight:1,ArrowUp:-1,ArrowLeft:-1}[e.key],r=e.key==="Home"?t[0]:e.key==="End"?t.at(-1):o?t[(i+o+t.length)%t.length]:void 0;r&&(e.preventDefault(),this.category=r.dataset.category,this.renderRoot.querySelector('nav [aria-selected="true"]')?.focus())}syncColorScheme(){let e=this.ownerDocument.createElement("span");e.style.cssText="display:none;background-color:var(--office-background)",this.renderRoot.append(e);let t=/\d+(\.\d+)?/g,i="";try{i=getComputedStyle(e).backgroundColor}catch{}if(e.remove(),!i)return;let[o=255,r=255,a=255]=(i.match(t)??[]).slice(0,3).map(Number);this.style.colorScheme=.2126*o+.7152*r+.0722*a<128?"dark":"light"}updated(e){e.has("open")&&h(this.open)&&this.syncColorScheme(),e.has("active")&&this.active&&this.fire("office-options-category",{id:this.active})}willUpdate(e){this.categories.some(t=>t.id===this.active)||(this.active=this.categories[0]?.id??""),e.has("open")&&h(this.open)&&(this.draftValues={...this.committed})}set(e,t){this.draftValues[e]=t,h(this.live)&&(this.committed[e]=t),this.fire("office-option-input",{key:e,value:t}),this.requestUpdate()}pane(e){return e?s`
			${e.description?s`<p class="lead">${e.description}</p>`:""}
			${e.disabled?s`<p class="unavailable">${e.disabled}</p>`:""}
			${e.sections.map(t=>s`<section>
						<h3>${t.title}</h3>
						${t.description?s`<p class="desc">${t.description}</p>`:""}
						${t.controls.map(i=>Wo(this,i))}
						${t.action?s`<button
										type="button"
										class="section-action"
										aria-haspopup="dialog"
										@click=${()=>t.action?.run()}
										>${t.action.label}</button
									>`:""}
						${t.slot?s`<slot name=${t.slot}></slot>`:""}
					</section>`)}
			${e.custom?s`<slot name="pane-${e.id}"></slot>`:""}
		`:""}render(){let e=this.categories.find(i=>i.id===this.active),t={...Go,...this.labels};return s`
			<office-ui-dialog
				heading=${this.heading??"Options"}
				close-label=${t.close}
				?open=${h(this.open)}
				@office-dialog-close=${i=>{i.defaultPrevented||(h(this.live)?this.commit():this.close())}}
			>
				${h(this.customBody)?s`<div class="custom" @keydown=${this.onPaneKey}><slot name="body"></slot></div>`:this.layout(e,t)}
			</office-ui-dialog>
		`}layout(e,t){return s`
			<div class="layout">
				<nav
					role="tablist"
					aria-orientation="vertical"
					aria-label=${t.categories}
					@keydown=${this.onNavKey}
				>
					${this.categories.map(i=>s`<button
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
					aria-labelledby=${g(e?`tab-${e.id}`:void 0)}
					>${this.pane(e)}</div
				>
			</div>
			<div slot="footer" class="actions">
				${this.defaults?s`<button type="button" class="reset" data-action="reset" @click=${this.resetAll}>
								${t.reset}
							</button>`:""}
				<button type="button" data-action="cancel" @click=${this.close}>${t.cancel}</button>
				<button type="button" class="primary" data-action="ok" @click=${this.commit}>
					${t.ok}
				</button>
			</div>
		`}},gs=k("office-ui-options-dialog",()=>Yo,[J]),Xo=`:host {
	display: inline-flex;
	flex-direction: column;
	align-items: flex-start;
	justify-content: flex-start;
	gap: var(--office-space-px);
	align-self: stretch;
}
:host([orientation='horizontal']) {
	flex-direction: row;
	align-items: center;
	gap: var(--office-space-0);
	align-self: auto;
}
::slotted(*) {
	flex-shrink: 0;
}
`,Jo=class extends S{static styles=$(Xo);render(){return s`<slot></slot>`}},ms=k("office-ui-ribbon-stack",()=>Jo),Qo=`:host {
	display: flex;
	flex-wrap: wrap;
	align-items: stretch;
	gap: var(--office-space-0);
	padding: var(--office-space-0) var(--office-space-1);
	background: var(--office-surface);
	border-bottom: var(--office-border-width) solid var(--office-border);
}

@media (forced-colors: active) {
	:host {
		border-bottom-color: CanvasText;
		background: Canvas;
	}
}
`,Zo="office-ui-button, office-ui-menu-button, office-ui-select, office-ui-checkbox, office-ui-switch",er=class extends S{static styles=$(Qo);constructor(){super(),this.addEventListener("keydown",e=>this.onKey(e))}items(){return[...this.querySelectorAll(Zo)].filter(e=>!e.hasAttribute("disabled"))}onKey(e){let t=this.getAttribute("aria-orientation")==="vertical",i=t?"ArrowDown":"ArrowRight";if(![i,t?"ArrowUp":"ArrowLeft","Home","End"].includes(e.key))return;let o=this.items(),r=o.findIndex(n=>n===e.target||n.contains(e.target));if(r<0||o.length===0)return;e.preventDefault();let a=e.key==="Home"?0:e.key==="End"?o.length-1:(r+(e.key===i?1:-1)+o.length)%o.length;o[a]?.focus()}willUpdate(){this.setAttribute("role","toolbar")}render(){return s`<slot></slot>`}},ws=k("office-ui-toolbar",()=>er),tr=["value","disabled","label","selected","hidden","data-display-label","data-description","style"];function ir(e){return e.map(t=>{let i=t.parentElement,o=i?.localName==="optgroup"?i:null;return{value:t.value,label:t.label||t.textContent?.trim()||"",disabled:t.disabled||!!o?.disabled,hidden:!!t.hidden||!!o?.hidden,group:o?.label??"",...t.dataset.displayLabel?{displayLabel:t.dataset.displayLabel}:{},...t.dataset.description?{description:t.dataset.description}:{},...t.style.fontFamily?{fontFamily:t.style.fontFamily}:{}}})}function ie(e,t,i){let o=e.ownerDocument.defaultView?.getComputedStyle(e).getPropertyValue(t).trim(),r=o?.endsWith("px")?parseFloat(o):NaN;return Number.isFinite(r)?r:i}function or(e,t,i){let o=e.ownerDocument.defaultView,r=t.getBoundingClientRect(),a=ie(i,"--office-space-2",8),n=ie(i,"--office-space-1",4),c=Math.max(0,o.innerWidth-a*2),f=Math.max(0,o.innerHeight-r.bottom-n-a),l=Math.max(0,r.top-n-a);e.style.minWidth=`${Math.min(r.width,c)}px`,e.style.maxWidth=`${c}px`;let d=i.getAttribute("data-font-picker")==="family"?ie(i,"--office-font-picker-max-height",320):ie(i,"--office-select-max-height",240);e.style.maxHeight=`${d}px`;let u=e.getBoundingClientRect().height,m=f<u&&l>f;e.style.maxHeight=`${Math.min(d,m?l:f)}px`;let{height:p,width:y}=e.getBoundingClientRect();e.style.top=`${Math.max(a,m?r.top-n-p:r.bottom+n)}px`,e.style.left=`${Math.max(a,Math.min(r.left,o.innerWidth-y-a))}px`}function xe(e,t,i){for(let o=0;o<e.length;o++)if(t=(t+i+e.length)%e.length,!e[t].disabled&&!e[t].hidden)return t;return t}var rr=8;function ar(e,t,i){let o=n=>!e[n]?.disabled&&!e[n]?.hidden,r=e.length-1,a=Math.max(0,Math.min(r,Math.max(t,0)+i*rr));for(let n=a;n>=0&&n<=r;n-=i)if(o(n))return n;return t}var sr=`/*
 * \`variant="ribbon-font"\` and \`variant="ribbon-icon"\` are the compact ribbon combo and icon
 * picker; \`data-font-picker="family"\` widens and lengthens the popup. Moved from pptx-viewer
 * (\`select-styles.ts\`, \`select-ribbon-styles.ts\`) and expressed in tokens.
 */
:host {
	display: inline-block;
	box-sizing: border-box;
	min-width: 0;
	max-width: 100%;
	color: var(--office-foreground);
	font: inherit;
	font-size: var(--office-font-size-sm);
	vertical-align: middle;
}
:host([disabled]) {
	opacity: 0.5;
	cursor: not-allowed;
}
button {
	box-sizing: border-box;
	width: 100%;
	min-height: var(--office-field-height);
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--office-space-2-5);
	padding: var(--office-space-1) var(--office-space-1-5);
	border: var(--office-border-width) solid var(--office-field-border);
	border-radius: var(--office-field-radius);
	background: var(--office-select-background);
	color: inherit;
	font: inherit;
	font-size: inherit;
	text-align: start;
	cursor: pointer;
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
button:disabled {
	cursor: not-allowed;
}
.value {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.chevron svg {
	display: none;
}
.chevron {
	flex: none;
	width: var(--office-chevron-size);
	height: var(--office-chevron-size);
	margin: 0 var(--office-space-0) var(--office-space-0) 0;
	border-right: calc(var(--office-border-width) * 1.5) solid currentColor;
	border-bottom: calc(var(--office-border-width) * 1.5) solid currentColor;
	transform: rotate(45deg);
}
:host([open]) .chevron {
	margin: var(--office-space-0) var(--office-space-0) 0 0;
	transform: rotate(225deg);
}

.menu {
	box-sizing: border-box;
	position: fixed;
	margin: 0;
	padding: var(--office-space-1);
	min-width: var(--office-select-menu-min-width);
	max-height: min(var(--office-select-max-height), 50vh);
	overflow: auto;
	border: var(--office-border-width) solid var(--office-field-border);
	border-radius: var(--_office-look-menu-radius, var(--office-field-radius));
	background: var(--office-popover);
	color: var(--office-popover-foreground);
	box-shadow: var(--_office-look-menu-shadow, var(--office-shadow));
	font: inherit;
	font-size: inherit;
}
.menu:not(:popover-open):not([data-fallback-open]) {
	display: none;
}
.option {
	display: block;
	box-sizing: border-box;
	width: 100%;
	padding: var(--office-space-1-5) var(--office-space-2);
	border-radius: var(--office-radius-sm);
	cursor: pointer;
	white-space: nowrap;
}
.group {
	padding: var(--office-space-1-5) var(--office-space-2) var(--office-space-0);
	color: var(--office-muted-foreground);
	font-size: 0.9em;
	font-weight: var(--office-font-weight-bold);
}
.option:not([aria-disabled='true']):hover,
.option[data-active]:not([aria-selected='true']) {
	background: var(--office-select-option-active);
}
.option[aria-selected='true'] {
	background: var(--office-accent);
	color: var(--office-accent-foreground);
}
.option[aria-selected='true']:hover {
	filter: brightness(1.08);
}
.option[aria-disabled='true'] {
	opacity: 0.45;
	cursor: not-allowed;
}
.description {
	flex: none;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-2xs);
}

/* Ribbon variants */
:host([variant^='ribbon-'][disabled]) {
	opacity: 0.4;
}
:host([variant^='ribbon-']) button {
	height: var(--office-ribbon-combo-height);
	min-height: var(--office-ribbon-combo-height);
	padding: var(--office-space-1) var(--office-space-2);
	gap: var(--office-space-1);
	border: var(--office-border-width) solid
		color-mix(in oklab, var(--office-border) 60%, transparent);
	border-radius: var(--office-radius-sm);
	font-size: var(--office-font-size-sm);
	background: color-mix(in oklab, var(--office-background) 60%, transparent);
	color: var(--office-foreground);
}
:host([variant^='ribbon-']) .value {
	flex: 1;
	min-width: 0;
}
:host([variant^='ribbon-']) .chevron {
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	margin: 0;
	border: 0;
	transform: none;
}
:host([variant^='ribbon-']) .chevron svg {
	display: block;
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
}
:host([variant='ribbon-font']) .chevron {
	color: var(--office-muted-foreground);
}
:host([variant='ribbon-font'][data-font-picker='size']) button {
	padding-inline: var(--office-space-1-5);
}
:host([variant='ribbon-icon']) button {
	width: var(--office-ribbon-icon-select-width);
	gap: var(--office-space-1-5);
	padding: var(--office-space-1-5) var(--office-space-2-5);
	border: 0;
	background: var(--office-surface);
	justify-content: center;
}
:host([variant='ribbon-icon']) :is(.value, .chevron) {
	display: none;
}
::slotted(svg[slot='icon']) {
	display: block;
	width: var(--office-icon-size-md);
	height: var(--office-icon-size-md);
	flex: none;
}
:host([variant^='ribbon-']) button:hover:not(:disabled) {
	background: var(--office-selected);
}
:host([variant^='ribbon-']) .menu {
	width: var(--office-select-ribbon-menu-width);
	padding: var(--office-space-1) 0;
	border-radius: var(--_office-look-menu-radius, var(--office-radius-lg));
	font-size: var(--office-font-size-sm);
}
:host([data-font-picker='family']) .menu {
	width: var(--office-font-picker-width);
}
:host([variant^='ribbon-']) .option {
	display: flex;
	justify-content: space-between;
	gap: var(--office-space-3);
	padding: var(--office-space-1-5) var(--office-space-3);
	border-radius: 0;
}
:host([variant^='ribbon-']) .option[aria-selected='true'] {
	background: transparent;
	color: var(--office-foreground);
}
:host([variant^='ribbon-']) .option:hover,
:host([variant^='ribbon-']) .option[data-active] {
	background: var(--office-surface);
	filter: none;
}
:host([variant^='ribbon-']) .group {
	padding: var(--office-space-2) var(--office-space-3) var(--office-space-1);
	text-transform: uppercase;
	letter-spacing: 0.02em;
	font-size: var(--office-font-size-2xs);
}

@media (pointer: coarse), (max-width: 767px) {
	button,
	:host([variant^='ribbon-']) button {
		min-height: var(--office-target-size-touch);
	}
	:host([variant^='ribbon-']) button {
		height: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	button,
	.menu {
		border-color: CanvasText;
		background: Canvas;
		color: CanvasText;
	}
	.option[aria-selected='true'],
	.option[data-active],
	.option:not([aria-disabled='true']):hover,
	:host([variant^='ribbon-']) .option[aria-selected='true'],
	:host([variant^='ribbon-']) .option[data-active],
	:host([variant^='ribbon-']) .option:hover {
		forced-color-adjust: none;
		background: Highlight;
		color: HighlightText;
	}
}
`,nr=0,lr=class extends S{static formAssociated=!0;static shadowRootOptions={..._.shadowRootOptions,delegatesFocus:!0};static styles=$(sr);static properties={value:{type:String,reflect:!0,noAccessor:!0},disabled:x,open:x,active:{state:!0},choices:{state:!0},opened:{state:!0}};static watched=["aria-label","aria-description","variant","data-font-picker","commit-on-reselect","data-mixed"];internals;observer;menuId=`office-ui-select-options-${++nr}`;requested=null;picking=!1;data=[];refreshFrame=0;search="";searchTimer=0;defaultValue="";constructor(){super(),this.disabled=!1,this.open=!1,this.active=-1,this.choices=[],this.opened=!1;try{this.internals=this.attachInternals()}catch{this.internals=void 0}let e=this.ownerDocument.defaultView?.MutationObserver;this.observer=e?new e(()=>{let t=this.ownerDocument.defaultView;this.refreshFrame||!t||(this.refreshFrame=t.requestAnimationFrame(()=>{this.refreshFrame=0,this.refresh()}))}):void 0}get options(){let e=[...this.querySelectorAll("option")];return e.length?e:this.data}set options(e){this.data=[...e],this.refresh()}get mixed(){return!this.picking&&this.hasAttribute("data-mixed")}get value(){if(this.mixed)return"";let e=this.requested,t=this.choices.length?this.choices:this.collect();return e!==null&&this.getAttribute("variant")==="ribbon-font"||e!==null&&(!t.length||t.some(i=>i.value===e))?e:[...this.querySelectorAll("option")].find(i=>i.selected)?.value??t.find(i=>!i.disabled&&!i.hidden)?.value??t[0]?.value??e??""}set value(e){this.requested=String(e??""),this.requestUpdate("value",void 0)}get selectedIndex(){return this.mixed?-1:this.options.findIndex(e=>e.value===this.value)}set selectedIndex(e){this.value=this.options[e]?.value??""}get menu(){return this.renderRoot.querySelector(".menu")}get trigger(){return this.renderRoot.querySelector("button")}focus(e){this.trigger?.focus(e)}formResetCallback(){this.value=this.defaultValue}formDisabledCallback(e){this.disabled=e}connectedCallback(){this.defaultValue=this.getAttribute("value")??"",this.observer?.observe(this,{childList:!0,subtree:!0,attributes:!0,characterData:!0,attributeFilter:tr}),this.choices=this.collect(),super.connectedCallback()}disconnectedCallback(){super.disconnectedCallback(),this.open=!1,this.closePopup();let e=this.ownerDocument.defaultView;e?.clearTimeout(this.searchTimer),this.searchTimer=0,this.search="",this.observer?.disconnect(),this.refreshFrame&&e?.cancelAnimationFrame(this.refreshFrame),this.refreshFrame=0}collect(){let e=[...this.querySelectorAll("option")];return e.length?ir(e):this.data.map(t=>({value:t.value,label:t.label,disabled:t.disabled===!0,hidden:!1,group:""}))}refresh(){this.choices=this.collect(),this.requestUpdate()}isSelected(e){return!this.mixed&&e.value===this.value}isUsable(e){return!!e&&!e.disabled&&!e.hidden}show(){if(this.choices=this.collect(),h(this.disabled)||this.open||!this.choices.some(t=>this.isUsable(t)))return;let e=this.choices.findIndex(t=>this.isSelected(t)&&this.isUsable(t));this.active=e>=0?e:this.choices.findIndex(t=>this.isUsable(t)),this.opened=!0,this.open=!0}close(){this.open=!1}openPopup(){let e=this.menu;if(!e)return;typeof e.showPopover=="function"&&e.showPopover(),this.position();let t=this.ownerDocument.defaultView;this.ownerDocument.addEventListener("pointerdown",this.onOutside,!0),t?.addEventListener("resize",this.position),t?.addEventListener("scroll",this.onScroll,!0)}closePopup(){let e=this.ownerDocument.defaultView;e?.clearTimeout(this.searchTimer),this.search="";try{this.menu?.matches(":popover-open")&&this.menu.hidePopover()}catch{}this.ownerDocument.removeEventListener("pointerdown",this.onOutside,!0),e?.removeEventListener("resize",this.position),e?.removeEventListener("scroll",this.onScroll,!0)}onOutside=e=>{e.composedPath().includes(this)||this.close()};onScroll=e=>{let{menu:t,trigger:i}=this;if(!this.open||!t||!i)return;let o=e.target;if(!(o===this||o instanceof Node&&(o===t||t.contains(o)))){if(o instanceof Element&&cr(o,this)){let r=i.getBoundingClientRect(),a=o.getBoundingClientRect();if(r.top<a.top-1||r.bottom>a.bottom+1){this.close();return}}this.position()}};position=()=>{let{menu:e,trigger:t}=this;this.open&&e&&t&&or(e,t,this)};move(e){this.open||this.show(),this.open&&(this.active=xe(this.choices,this.active,e))}commit(e){let t=this.choices[e];if(!t||!this.isUsable(t))return;let i=!this.isSelected(t);this.value=t.value,this.close(),this.trigger?.focus(),(i||this.hasAttribute("commit-on-reselect"))&&(this.picking=!0,this.dispatchEvent(new Event("input",{bubbles:!0,composed:!0})),this.dispatchEvent(new Event("change",{bubbles:!0,composed:!0})),this.picking=!1)}onKeyDown(e){if(h(this.disabled))return;let t=()=>{e.preventDefault(),e.stopPropagation()};e.key==="ArrowDown"||e.key==="ArrowUp"?(t(),this.move(e.key==="ArrowDown"?1:-1)):e.key==="Home"||e.key==="End"?(t(),this.show(),this.active=e.key==="Home"?xe(this.choices,-1,1):xe(this.choices,0,-1)):e.key==="PageUp"||e.key==="PageDown"?(t(),this.show(),this.active=ar(this.choices,this.active,e.key==="PageDown"?1:-1)):e.key==="Enter"||e.key===" "?(t(),this.open?this.commit(this.active):this.show()):e.key==="Escape"&&this.open?(t(),this.close(),this.trigger?.focus()):e.key==="Tab"?this.close():e.key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&(e.stopPropagation(),this.typeAhead(e.key))}typeAhead(e){let t=this.ownerDocument.defaultView;this.search+=e.toLocaleLowerCase(),t?.clearTimeout(this.searchTimer),this.searchTimer=t?.setTimeout(()=>{this.search=""},700)??0,this.show();let i=this.choices.findIndex(o=>this.isUsable(o)&&o.label.toLocaleLowerCase().startsWith(this.search));i>=0&&(this.active=i)}willUpdate(){this.choices=this.collect(),this.requested===null&&this.choices.length&&(this.requested=this.value,this.requestUpdate("value",void 0)),this.internals?.setFormValue?.(h(this.disabled)?null:this.value),h(this.disabled)&&this.open&&(this.open=!1)}updated(e){e.has("open")&&(this.open?this.openPopup():e.get("open")!==void 0&&this.closePopup()),this.open&&(this.position(),this.menu?.querySelector("[data-active]")?.scrollIntoView?.({block:"nearest"}))}optionTemplates(){let e="";return this.choices.map((t,i)=>{if(t.hidden)return"";let o=t.group&&t.group!==e?s`<div class="group" role="presentation">${t.group}</div>`:"";e=t.group;let r=t.displayLabel??t.label,a=t.description?s`<span class="description">${t.description}</span>`:"";return s`${o}<div
					class="option"
					role="option"
					id="${this.menuId}-${i}"
					data-index=${i}
					?data-active=${this.open&&i===this.active}
					aria-selected=${String(this.isSelected(t))}
					aria-disabled=${String(t.disabled)}
					style=${Ze({"font-family":t.fontFamily})}
					>${r}${a}</div
				>`})}render(){let e=this.value,t=this.choices.find(a=>this.isSelected(a)),i=this.getAttribute("aria-label"),o=h(this.open),r=typeof HTMLElement.prototype.showPopover=="function";return s`
			<button
				part="trigger"
				type="button"
				role="combobox"
				aria-haspopup="listbox"
				aria-expanded=${String(o)}
				aria-controls=${this.menuId}
				aria-label=${g(i??void 0)}
				aria-description=${g(this.getAttribute("aria-description")??void 0)}
				aria-activedescendant=${g(o&&this.active>=0?`${this.menuId}-${this.active}`:void 0)}
				?disabled=${h(this.disabled)}
				@click=${()=>this.open?this.close():this.show()}
				@keydown=${this.onKeyDown}
			>
				<slot name="icon"></slot>
				<span class="value" part="value">${t?.displayLabel??t?.label??e}</span>
				<span class="chevron" part="indicator" aria-hidden="true">
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path d="m6 9 6 6 6-6"></path>
					</svg>
				</span>
			</button>
			<div
				class="menu"
				id=${this.menuId}
				role="listbox"
				popover="manual"
				part="popup"
				?data-fallback-open=${o&&!r}
				@pointerdown=${a=>{a.target.closest("[data-index]")&&a.preventDefault()}}
				@click=${a=>{let n=a.target.closest("[data-index]");n&&this.commit(Number(n.dataset.index))}}
			>
				${this.querySelector('[slot="custom"]')?s`<slot name="custom"></slot>`:""}
				${this.opened?Qe(e,this.optionTemplates()):""}
			</div>
		`}},ys=k("office-ui-select",()=>lr);function cr(e,t){for(let i=t;i;){if(i===e)return!0;i=i instanceof ShadowRoot?i.host:i.parentNode}return!1}var dr=`:host {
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
`,Ct=e=>`${Math.round(e)}%`,fr=(e,t)=>`${Ct(e)}, ${t}`,hr=class extends S{static activateEvent="office-status-activate";static styles=$(dr);static properties={label:{type:String},hasCollaboration:{state:!0}};model;constructor(){super(),this.label=null,this.hasCollaboration=!1}get state(){return this.model}set state(e){this.model=e??void 0,this.toggleAttribute("data-controlled",this.model!==void 0),this.requestUpdate("state")}activate(e){this.fire(this.constructor.activateEvent,{id:e})}onKeydown(e){let{key:t,ctrlKey:i,metaKey:o,altKey:r}=e;(t===" "||t==="Enter")&&!i&&!o&&!r&&e.stopPropagation()}willUpdate(){this.setAttribute("role","group"),this.hasAttribute("aria-label")||this.setAttribute("aria-label",this.label??"Status")}button(e,t){return s`<button
			type="button"
			class=${e}
			data-id=${t.id}
			title=${t.label}
			aria-label=${t.label}
			aria-pressed=${g(t.pressed===void 0?void 0:String(t.pressed))}
			?hidden=${t.hidden===!0}
			?disabled=${t.disabled===!0}
			@click=${()=>this.activate(t.id)}
			@keydown=${this.onKeydown}
			>${A(t.icon,"icon")}${t.text?s`<span class="label">${t.text}</span>`:""}</button
		>`}zoomStep(e,t,i){return s`<button
			type="button"
			class="zoom-step"
			data-id=${e}
			title=${t}
			aria-label=${t}
			@click=${()=>this.activate(e)}
			@keydown=${this.onKeydown}
			>${A(i,"icon")}</button
		>`}render(){let e=this.model,t=e?.items??[],i=e?.toggles??[],o=e?.views||[],r=e?.zoom,a=o.every(d=>d.hidden===!0),n=i.every(d=>d.hidden===!0),c=!r||r.hidden===!0,f=r?Ct(r.percent):"",l=r?fr(r.percent,r.fitLabel):"";return s`
			<div class="bar" part="bar">
				<span class="items" ?hidden=${t.length===0}>
					${M(t,d=>d.id,d=>d.action?s`<button
										type="button"
										class="item text-action"
										data-item=${d.id}
										title=${g(d.title)}
										@click=${()=>this.activate(d.id)}
										@keydown=${this.onKeydown}
										>${d.text}</button
									>`:s`<span
										class="item${d.tone==="saving"?" saving":""}${d.tone==="error"?" error":""}${d.narrowHide?" narrow-hide":""}${d.srOnly?" sr":""}"
										data-item=${d.id}
										title=${g(d.title)}
										aria-live=${g(d.live?"polite":void 0)}
										>${d.text}</span
									>`)}
				</span>
				<slot></slot>
				<span class="spacer" ?hidden=${!e}></span>
				<slot name="summary"></slot>
				<span class="toggles" ?hidden=${n}>
					${M(i,d=>d.id,d=>this.button("toggle",d))}
				</span>
				<i class="sep tight" aria-hidden="true" ?hidden=${a||n}></i>
				<div class="group views" part="views" ?hidden=${a}>
					${M(o,d=>d.id,d=>this.button("view",d))}
				</div>
				<i class="sep tight" aria-hidden="true" ?hidden=${!this.hasCollaboration}></i>
				<slot
					name="collaboration"
					@slotchange=${d=>this.hasCollaboration=d.target.assignedNodes().length>0}
				></slot>
				<slot name="end"></slot>
				<i class="sep tight" aria-hidden="true" ?hidden=${c}></i>
				<div class="group zoom" part="zoom" ?hidden=${c}>
					${this.zoomStep("zoomOut",r?.outLabel??"",r?.outIcon??"minus")}
					<button
						type="button"
						class="zoom-fit"
						data-id="zoomFit"
						title=${r?.fitLabel??""}
						aria-label=${l}
						@click=${()=>this.activate("zoomFit")}
						@keydown=${this.onKeydown}
						>${f}</button
					>${this.zoomStep("zoomIn",r?.inLabel??"",r?.inIcon??"plus")}</div
				>
			</div>
		`}},xs=k("office-ui-status-bar",()=>hr),ur=`:host {
	display: inline-flex;
	align-items: center;
	gap: var(--office-space-1);
	white-space: nowrap;
}
.label {
	color: var(--office-muted-foreground);
}
button {
	all: unset;
	display: inline-flex;
	gap: var(--office-space-1);
	align-items: center;
	cursor: pointer;
	padding: 0 var(--office-space-1);
	min-height: var(--office-target-size);
	border-radius: var(--office-radius-sm);
}
button:hover {
	background: var(--office-background);
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
}
@media (forced-colors: active) {
	.label {
		color: GrayText;
	}
	button:focus-visible {
		outline-color: Highlight;
	}
}
span.wrap {
	display: inline-flex;
	gap: var(--office-space-1);
}
`,pr=class extends S{static shadowRootOptions={..._.shadowRootOptions,delegatesFocus:!0};static styles=$(ur);static properties={label:{type:String},value:{type:String,reflect:!0},interactive:x};constructor(){super(),this.label="",this.value="",this.interactive=!1}render(){let e=s`${this.label?s`<span class="label">${this.label}</span>`:""}<span
				class="value"
				>${this.value}</span
			>`;return this.interactive?s`<button
					type="button"
					class="wrap"
					@click=${()=>this.fire("office-status-activate",{id:this.getAttribute("id")??""})}
					>${e}</button
				>`:s`<span class="wrap">${e}</span>`}},ks=k("office-ui-status-item",()=>pr),br=`:host {
	position: relative;
	display: flex;
	align-items: stretch;
	min-width: 0;
	min-height: var(--office-tab-height);
	gap: var(--office-space-0);
	padding: 0 var(--office-space-1-5);
	background: var(--office-surface);
	color: var(--office-muted-foreground);
	border-top: var(--office-border-width) solid var(--office-border);
	font-size: var(--office-font-size-sm);
	font-family: var(--office-font);
}
.step {
	flex: none;
	display: inline-grid;
	place-items: center;
	width: var(--office-target-size);
	min-height: var(--office-target-size);
	padding: 0;
	border: 0;
	background: transparent;
	color: inherit;
	cursor: pointer;
}
.step:disabled {
	opacity: 0.4;
	cursor: default;
}
.add {
	font-size: var(--office-font-size-xl);
	line-height: 1;
}
.add[hidden] {
	display: none;
}
.list {
	display: flex;
	align-items: stretch;
	min-width: 0;
	overflow-x: auto;
	scrollbar-width: thin;
}
.tab {
	flex: none;
	max-width: var(--office-tab-max-width);
	min-height: var(--office-target-size);
	margin-top: calc(-1 * var(--office-space-px));
	padding: var(--office-space-0) var(--office-space-3-5);
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
	border: var(--office-border-width) solid transparent;
	border-top: 0;
	border-radius: 0 0 var(--office-radius) var(--office-radius);
	background: transparent;
	color: inherit;
	font: inherit;
	cursor: pointer;
}
.tab:hover {
	color: var(--office-foreground);
}
.tab[aria-selected='true'] {
	border-color: var(--office-border);
	background: var(--office-background);
	color: var(--office-accent-ink);
	font-weight: 600;
	box-shadow: inset 0 var(--office-border-width-thick) 0 var(--office-accent);
}
:host([plain]) .tab[aria-selected='true'] {
	border-color: transparent;
	background: transparent;
	box-shadow: none;
}
::slotted([slot='after-tabs']) {
	align-self: center;
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: calc(-1 * var(--office-focus-width));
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
@media (forced-colors: active) {
	:host {
		border-top-color: CanvasText;
	}
	.tab[aria-selected='true'],
	:host([plain]) .tab[aria-selected='true'] {
		background: Highlight;
		color: HighlightText;
		forced-color-adjust: none;
	}
}

:host([reorderable]) .tab {
	touch-action: none;
}
.tab.dragging {
	opacity: 0.6;
}
.marker {
	position: absolute;
	top: var(--office-space-1);
	bottom: var(--office-space-1);
	width: var(--office-border-width-thick);
	margin-left: calc(-0.5 * var(--office-border-width-thick));
	background: var(--office-accent);
	pointer-events: none;
}
`;function vr(e,t){for(let i=0;i<e.length;i++){let o=e[i].getBoundingClientRect();if(t<o.left+o.width/2)return i}return e.length}function gr(e,t){return t>e?t-1:t}function mr(e){let{area:t}=e,i=t.ownerDocument,o,r,a=p=>p.stopPropagation(),n=()=>{t.addEventListener("click",a,{capture:!0,once:!0}),setTimeout(()=>t.removeEventListener("click",a,!0),0)},c=()=>{r?.remove(),r=void 0,o?.tab.classList.remove(e.draggingClass),o=void 0,i.removeEventListener("keydown",f,!0)},f=p=>{p.key!=="Escape"||!o||(p.preventDefault(),p.stopPropagation(),o.dragging&&n(),c())},l=p=>{if(p.button!==0)return;let y=p.target.closest?.(e.tabSelector);!y||!e.canDrag(y)||(o={tab:y,x:p.clientX,pointer:p.pointerId,dragging:!1,slot:-1},i.addEventListener("keydown",f,!0))},d=p=>{if(!o||p.pointerId!==o.pointer)return;if(!o.dragging){if(Math.abs(p.clientX-o.x)<5)return;o.dragging=!0,o.tab.classList.add(e.draggingClass);try{t.setPointerCapture?.(p.pointerId)}catch{}}let y=e.tabs(),[w,T]=e.limit?.(o.tab)??[0,y.length];o.slot=Math.max(w,Math.min(T,vr(y,p.clientX))),r??=i.createElement("div"),r.className=e.markerClass,r.setAttribute("aria-hidden","true");let v=e.markerBox.getBoundingClientRect(),z=(y[o.slot]??y[y.length-1])?.getBoundingClientRect(),C=z?o.slot<y.length?z.left:z.right:0;r.style.left=`${C-v.left+e.markerBox.scrollLeft}px`,e.markerParent.append(r)},u=p=>{if(!o||p.pointerId!==o.pointer)return;let{dragging:y,tab:w,slot:T}=o;c(),!(!y||T<0)&&(n(),e.drop(w,T))},m=p=>{o&&p.pointerId===o.pointer&&c()};return t.addEventListener("pointerdown",l),t.addEventListener("pointermove",d),t.addEventListener("pointerup",u),t.addEventListener("pointercancel",m),()=>{c(),t.removeEventListener("pointerdown",l),t.removeEventListener("pointermove",d),t.removeEventListener("pointerup",u),t.removeEventListener("pointercancel",m)}}var mt={ArrowLeft:-1,ArrowRight:1,ArrowUp:-1,ArrowDown:1},wr=class extends S{static styles=$(br);static properties={selected:{type:String,noAccessor:!0},label:{type:String},previousLabel:{attribute:"previous-label",type:String},nextLabel:{attribute:"next-label",type:String},addLabel:{attribute:"add-label",type:String},addTitle:{attribute:"add-title",type:String},addDisabled:{attribute:"add-disabled",...x},disabled:x,reorderable:x,horizontalKeysOnly:{attribute:"horizontal-keys-only",...x}};disposeDrag;items=[];picked=null;constructor(){super(),this.label=null,this.previousLabel=null,this.nextLabel=null,this.addLabel=null,this.addTitle=null,this.addDisabled=!1,this.disabled=!1,this.reorderable=!1,this.horizontalKeysOnly=!1}get tabs(){return this.items.map(e=>({...e}))}set tabs(e){let t=this.items;this.items=(Array.isArray(e)?e:[]).filter(i=>i&&typeof i.id=="string").map(i=>({id:i.id,label:String(i.label??""),...i.title===void 0?{}:{title:String(i.title)},...i.group===void 0?{}:{group:String(i.group)}})),this.requestUpdate("tabs",t)}get selected(){return this.picked??""}set selected(e){let t=this.selected;this.picked=e===null?null:String(e),this.reflectAttribute("selected",this.picked,{}),this.requestUpdate("selected",t)}index(){return this.items.findIndex(e=>e.id===this.selected)}move(e,t){let i=this.items[Math.max(0,Math.min(this.items.length-1,this.index()+e))];i&&this.choose(i.id,t)}choose(e,t){h(this.disabled)||(e!==this.selected&&this.fire("office-tab-select",{id:e},!0)&&(this.selected=e),t&&[...this.renderRoot.querySelectorAll(".tab")].find(i=>i.dataset.id===this.selected)?.focus())}onListClick(e){let t=e.target.closest(".tab");t?.dataset.id!==void 0&&this.choose(t.dataset.id,!1)}onKey(e){if(!(h(this.horizontalKeysOnly)&&(e.key==="ArrowUp"||e.key==="ArrowDown")))if(e.key==="Home"||e.key==="End"){e.preventDefault();let t=e.key==="Home"?this.items[0]:this.items[this.items.length-1];t&&this.choose(t.id,!0)}else mt[e.key]!==void 0&&(e.preventDefault(),this.move(mt[e.key],!0))}connectedCallback(){super.connectedCallback(),this.hasUpdated&&this.wireDrag()}disconnectedCallback(){this.disposeDrag?.(),this.disposeDrag=void 0,super.disconnectedCallback()}wireDrag(){let e=this.renderRoot.querySelector(".list");if(!e||this.disposeDrag)return;let t=()=>[...e.querySelectorAll(".tab")],i=o=>this.items.find(r=>r.id===o.dataset.id)?.group;this.disposeDrag=mr({area:e,tabs:t,tabSelector:".tab",canDrag:o=>h(this.reorderable)&&!h(this.disabled)&&!!o.dataset.id,draggingClass:"dragging",markerClass:"marker",markerParent:this.renderRoot,markerBox:this,limit:o=>{let r=i(o),a=t().filter(c=>i(c)===r),n=t().indexOf(a[0]);return[n,n+a.length]},drop:(o,r)=>{let a=t().indexOf(o),n=gr(a,r);a>=0&&n!==a&&this.fire("office-tab-reorder",{id:o.dataset.id,index:n})}})}firstUpdated(e){this.wireDrag()}updated(e){!e.has("selected")&&!e.has("tabs")||this.renderRoot.querySelector('.tab[aria-selected="true"]')?.scrollIntoView?.({block:"nearest",inline:"nearest"})}render(){let e=h(this.disabled),t=this.index(),i=this.previousLabel||"Previous",o=this.nextLabel||"Next";return s`
			<button
				type="button"
				class="step"
				aria-label=${i}
				title=${i}
				?disabled=${e||t<=0}
				@click=${()=>this.move(-1,!1)}
				>${A("chevronLeft","icon")}</button
			>
			<button
				type="button"
				class="step"
				aria-label=${o}
				title=${o}
				?disabled=${e||t<0||t>=this.items.length-1}
				@click=${()=>this.move(1,!1)}
				>${A("chevronRight","icon")}</button
			>
			<div
				class="list"
				role="tablist"
				aria-label=${this.label??"Tabs"}
				@click=${this.onListClick}
				@keydown=${this.onKey}
			>
				${this.items.map((r,a)=>{let n=r.id===this.selected;return s`<button
						type="button"
						class="tab"
						role="tab"
						data-id=${r.id}
						title=${r.title??r.label}
						aria-selected=${String(n)}
						tabindex=${n||t<0&&a===0?0:-1}
						?disabled=${e}
						>${r.label}</button
					>`})}
			</div>
			<slot name="after-tabs"></slot>
			<button
				type="button"
				class="step add"
				aria-label=${this.addLabel??"Add"}
				title=${this.addTitle??this.addLabel??""}
				?hidden=${!this.addLabel}
				?disabled=${e||h(this.addDisabled)}
				@click=${()=>!h(this.addDisabled)&&this.fire("office-command",{command:"tab-add"})}
				>+</button
			>
		`}},$s=k("office-ui-tab-strip",()=>wr),yr=`:host {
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
`,xr=class extends S{static toggleEvent="office-section-toggle";static mixedApplyEvent="office-mixed-apply";static styles=$(yr);static properties={label:{type:String},open:x,mixed:x,mixedLabel:{type:String,attribute:"mixed-label"},mixedHint:{type:String,attribute:"mixed-hint"},mixedFields:{attribute:!1}};constructor(){super(),this.label="",this.open=!1,this.mixed=!1,this.mixedLabel="",this.mixedHint="",this.mixedFields=[]}focus(e){this.shadowRoot?.querySelector("summary")?.focus(e)}onToggle(e){e.preventDefault();let t=!this.open,i=this.constructor.toggleEvent;this.fire(i,{open:t},!0)&&(this.open=t)}renderMixedFields(){if(this.mixedFields.length===0)return b;let e=this.constructor.mixedApplyEvent;return s`<ul class="mixed" part="mixed-fields" aria-label=${this.mixedHint||b}>
			${this.mixedFields.map(t=>s`<li>
						<span class="label">${t.label}</span
						><span class="badge">${this.mixedLabel||"Mixed"}</span>${t.action?s`<button
										type="button"
										title=${this.mixedHint||b}
										aria-label=${`${t.label}: ${t.action}`}
										@click=${()=>this.fire(e,{id:t.id})}
									>
										${t.action}
									</button>`:b}
					</li>`)}
		</ul>`}render(){let e=this.mixed?s`<span class="badge" part="badge">${this.mixedLabel||"Mixed"}</span>`:b;return s`<details ?open=${this.open}
			><summary part="heading" @click=${t=>this.onToggle(t)}
				>${A("chevronRight","chevron",!0)}<span class="label" part="label"
					>${this.label}</span
				>${e}</summary
			><div class="body" part="body">${this.renderMixedFields()}<slot></slot></div
		></details>`}},Ss=k("office-ui-format-section",()=>xr);function kr(e,t){if(e.match)return e.match(t);let i=t.trim().toLowerCase();return(e.commands??[]).filter(o=>o.label.toLowerCase().includes(i))}var $r=`:host {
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
`,wt={fileName:""},Sr=class extends S{static autosaveEvent="office-autosave-toggle";static commandEvent="office-command";static searchEvent="office-command-search";static switchTag="office-ui-switch";static searchTag="office-ui-search";static styles=$($r);static properties={placement:{type:String,noAccessor:!0},stop:{state:!0},found:{state:!0},active:{state:!0},resultsOpen:{state:!0},searchExpanded:{state:!0},live:{state:!0}};model=wt;wasCollapsed=!1;constructor(){super(),this.stop="",this.found=[],this.active=0,this.resultsOpen=!1,this.searchExpanded=!1,this.live=""}get state(){return this.model}set state(e){this.model=e??wt,this.requestUpdate("state")}get placement(){return this.getAttribute("placement")==="belowRibbon"?"belowRibbon":"titleBar"}set placement(e){this.getAttribute("placement")!==e&&this.setAttribute("placement",e),this.requestUpdate("placement")}get searchField(){return this.ensureRendered(),this.renderRoot.querySelector('[part="search"]')}activate(e){this.fire(this.constructor.commandEvent,{command:e})}rendered(){}enabledButtons(){return[...this.renderRoot.querySelectorAll(".qat button:not(:disabled)")]}onQatFocus(e){let t=e.target.closest("button");t?.dataset.command&&(this.stop=t.dataset.command)}onQatKey(e){if(e.ctrlKey||e.metaKey||e.altKey)return;let t=this.enabledButtons(),i=t.findIndex(a=>a===e.target.closest("button")),o=t.length-1,r={ArrowRight:(i+1)%t.length,ArrowLeft:(i+o)%t.length,Home:0,End:o}[e.key]??-1;r>=0&&i>=0&&(e.preventDefault(),t[r]?.focus()),(r>=0||e.key===" "||e.key==="Enter")&&e.stopPropagation()}quickAccess(){let e=this.model.quickAccess,t=e?.items??[],i=t.filter(r=>r.disabled!==!0),o=i.find(r=>r.id===this.stop)??i[0];return s`<div
			class="qat"
			role="toolbar"
			part="quick-access"
			aria-label=${e?.label??""}
			?hidden=${t.length===0}
			@focusin=${this.onQatFocus}
			@keydown=${this.onQatKey}
		>
			${M(t,r=>r.id,r=>s`<button
						type="button"
						data-command=${r.id}
						aria-label=${r.label}
						title=${g(r.title)}
						tabindex=${r===o?0:-1}
						?disabled=${r.disabled===!0}
						@click=${()=>this.activate(r.id)}
						>${A(r.icon,"icon")}${e?.showLabels===!0?s`<small>${r.label}</small>`:""}</button
					>`)}
		</div>`}get query(){return this.searchField?.value??""}openResults(){let e=this.model.search,t=this.query;if(!e||!t.trim())return this.closeResults();this.found=[...kr(e,t)].slice(0,8),this.active=Math.min(this.active,Math.max(this.found.length-1,0)),this.resultsOpen=!0,this.live=this.found.length>0?e.heading:e.empty}closeResults(){this.resultsOpen=!1,this.live="",this.found=[]}expandSearch(){this.searchExpanded=!0,this.isUpdatePending&&this.performUpdate(),this.searchField?.focus()}onSearchFocus(){this.model.search?.collapsed&&!this.searchExpanded&&(this.searchExpanded=!0),this.openResults()}commit(e){let t=this.query;this.searchField.value="",this.closeResults(),this.model.search?.collapsed&&(this.searchExpanded=!1),this.fire(this.constructor.searchEvent,e?{query:t,command:e.id}:{query:t})}onSearchKey(e){let{key:t,ctrlKey:i,metaKey:o}=e,r=this.searchField;t==="Enter"&&r.value.trim()?this.commit(this.found[this.active]):t==="Escape"&&r.value?(r.value="",this.closeResults()):t==="Escape"&&this.model.search?.collapsed&&this.searchExpanded?(this.searchExpanded=!1,this.isUpdatePending&&this.performUpdate(),this.renderRoot.querySelector(".search-toggle")?.focus()):(t==="ArrowDown"||t==="ArrowUp")&&this.found.length>0&&(e.preventDefault(),this.active=(this.active+(t==="ArrowDown"?1:this.found.length-1))%this.found.length),!i&&!o&&e.stopPropagation()}onSearchBlur(e){let t=e.relatedTarget,i=this.renderRoot.querySelector(".box");(!t||!i?.contains(t))&&(this.closeResults(),this.model.search?.collapsed&&(this.searchExpanded=!1))}results(e){if(!e||!this.resultsOpen)return s`<div class="results" role="listbox" hidden></div>
				<div class="sr" role="status"></div>`;let t=this.query,i=(o,r)=>{o.preventDefault(),r()};return s`
			<div class="results" role="listbox" ?hidden=${!this.resultsOpen}>
				${this.found.length>0?s`<div class="heading">${e.heading}</div> ${this.found.map((o,r)=>s`<button
											type="button"
											role="option"
											tabindex="-1"
											aria-selected=${String(r===this.active)}
											@mousedown=${a=>i(a,()=>this.commit(o))}
											@mouseenter=${()=>this.active=r}
											><span>${o.label}</span
											><span class="cat">${o.category??""}</span></button
										>`)}`:s`<div class="empty">${e.empty}</div>`}
				${e.content?s`<button
								type="button"
								class="content"
								tabindex="-1"
								@mousedown=${o=>i(o,()=>this.commit())}
								>${A(e.contentIcon??"search","icon")}<span
									>${e.content(t)}</span
								></button
							>`:""}
			</div>
			<div class="sr" role="status">${this.live}</div>
		`}searchBox(){let e=this.model.search,t=!!e?.collapsed&&!this.searchExpanded,i=I(this.constructor.searchTag);return s`<span class="search" ?hidden=${!e}>
			<button
				type="button"
				class="search-toggle"
				part="search-toggle"
				aria-label=${e?.label??""}
				title=${e?.label??""}
				aria-expanded=${String(!t)}
				?hidden=${!e||!t}
				@click=${this.expandSearch}
				>${A(e?.contentIcon??"search","icon")}</button
			>
			<div class="box" ?hidden=${!e||t} @focusout=${this.onSearchBlur}>
				${F`<${i}
					variant="titlebar"
					part="search"
					placeholder=${g(e?.placeholder)}
					aria-label=${g(e?.label)}
					@input=${()=>{this.active=0,this.openResults()}}
					@focusin=${this.onSearchFocus}
					@keydown=${this.onSearchKey}
				></${i}>`}
				${this.results(e)}
			</div>
		</span>`}autosave(){let e=this.model.autosave,t=I(this.constructor.switchTag);return s`<span class="autosave" ?hidden=${!e}>
				<span class="label">${e?.label??""}</span>
				${F`<${t}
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
			<i class="sep" aria-hidden="true" ?hidden=${!e}></i>`}willUpdate(e){let t=this.model.quickAccess?.items??[];this.toggleAttribute("data-empty",this.placement==="belowRibbon"&&t.length===0);let i=!!this.model.search?.collapsed;i!==this.wasCollapsed&&(this.wasCollapsed=i,this.searchExpanded=!1),e.has("state")&&this.resultsOpen&&this.openResults()}updated(){this.rendered()}render(){let e=this.model,t=this.placement==="belowRibbon",i=e.quickAccess?.items??[];return t?s`<div class="bar" part="bar">${this.quickAccess()}</div>`:s`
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
		`}},zs=k("office-ui-title-bar",()=>Sr,[zt,ct]),zr=`:host {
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
`,yt=(e,t,i)=>Math.min(i,Math.max(t,Math.round(e))),oe=(e,t)=>Number.isFinite(e)?e:t,Ar=class extends S{static styles=$(zr,Ve);static properties={value:{type:Number,reflect:!0,noAccessor:!0},min:{type:Number},max:{type:Number},step:{type:Number},disabled:x,fit:{type:String,reflect:!0},label:{type:String},outLabel:{type:String,attribute:"out-label"},inLabel:{type:String,attribute:"in-label"},sliderLabel:{type:String,attribute:"slider-label"}};requested=100;constructor(){super(),this.min=10,this.max=400,this.step=10,this.disabled=!1,this.fit=null,this.label=null,this.outLabel=null,this.inLabel=null,this.sliderLabel=null}get value(){return yt(this.requested,this.low,this.high)}set value(e){let t=this.value;this.requested=oe(Number(e),100),this.requestUpdate("value",t)}get low(){return oe(this.min,10)}get high(){return Math.max(this.low,oe(this.max,400))}stepBy(e){let t=Math.max(1,oe(this.step,10)),i=this.value,o=e>0?Math.floor(i/t)*t+t:Math.ceil(i/t)*t-t;this.commit(o,"change")}commit(e,t){if(h(this.disabled))return;let i=yt(e,this.low,this.high);i===this.value&&t==="change"||(this.value=i,this.dispatchEvent(new Event("input",{bubbles:!0,composed:!0})),t==="change"&&this.dispatchEvent(new Event("change",{bubbles:!0,composed:!0})))}willUpdate(){this.setAttribute("role","group"),this.setAttribute("aria-label",this.label??"Zoom")}render(){let{value:e}=this,t=h(this.disabled),i=this.fit||"Fit",o=this.outLabel||"Zoom out",r=this.inLabel||"Zoom in";return s`
			<button
				type="button"
				aria-label=${o}
				title=${o}
				?disabled=${t||e<=this.low}
				@click=${()=>this.stepBy(-1)}
				>−</button
			>
			${Ge({label:this.sliderLabel||"Zoom",value:e,valueText:`${e}%`,min:this.low,max:this.high,disabled:t,onInput:a=>this.commit(a,"input"),onChange:()=>this.dispatchEvent(new Event("change",{bubbles:!0,composed:!0}))})}
			<button
				type="button"
				aria-label=${r}
				title=${r}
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
				>${A("fitPage","fit-icon")}</button
			>
		`}},As=k("office-ui-zoom-slider",()=>Ar),Cr=`/* Tokens: --office-field-*, --office-border, --office-selected. */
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
`,Er=["\xA9","\xAE","\u2122","\xA7","\xB6","\u2020","\u2021","\u2022","\u2026","\u2013","\xB0","\xB1","\xD7","\xF7","\u2260","\u2264","\u2265","\u2248","\u221E","\u221A","\u2211","\u03C0","\u03A9","\xB5","\u20AC","\xA3","\xA5","\xA2","\u2190","\u2192","\u2191","\u2193","\u2194","\u21D2","\u2713","\u2717","\u2605","\u2606","\u25CF","\u25CB","\u25A0","\u25A1","\u25B2","\u25BC","\u25C6","\u2665","\u263A","\xBD"],ke=e=>`U+${e.codePointAt(0).toString(16).toUpperCase().padStart(4,"0")}`,Tr=class extends S{static styles=$(Cr);static properties={symbols:{attribute:!1},label:{type:String},fontLabel:{type:String},disabled:x,code:{state:!0},font:{state:!0}};constructor(){super(),this.symbols=Er,this.label=null,this.fontLabel=null,this.disabled=!1,this.code="",this.font=""}pick(e){h(this.disabled)||W(this,"office-symbol-pick",{symbol:e,code:ke(e)})}onCode(e){e.stopPropagation(),this.code=e.target.value}insertCode(){let e=ne(this.code);e&&this.pick(e)}willUpdate(){this.setAttribute("role","group"),this.setAttribute("aria-label",this.label??"Symbols")}render(){let e=h(this.disabled),t=ne(this.code),i=this.font?Te(this.font):this.symbols??[];return s`<select
				aria-label=${this.fontLabel??"Font"}
				?disabled=${e}
				@change=${o=>{o.target instanceof HTMLSelectElement&&(this.font=o.target.value)}}
			>
				<option value="">Unicode</option>
				${Ee.map(o=>s`<option value=${o}>${o}</option>`)} </select
			><div class="grid" part="grid"
				>${i.map(o=>s`<button
							type="button"
							class="symbol"
							title=${`${o} ${ke(o)}`}
							aria-label=${`${o} ${ke(o)}`}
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
			>`}},Lr=k("office-ui-symbol-picker",()=>Tr);function Cs(e,t){let i=e.ownerDocument,o=i.defaultView?.customElements;J(o),Lr(o);let r=i.createElement("office-ui-dialog");r.heading=t.heading,r.closeLabel=t.close;let a=i.createElement("office-ui-symbol-picker");return a.label=t.heading,a.fontLabel=t.font??null,r.append(a),new Promise(n=>{a.addEventListener("office-symbol-pick",c=>{n(c.detail.symbol),r.close()}),r.addEventListener("office-dialog-close",()=>{n(void 0),queueMicrotask(()=>r.remove())}),e.append(r),r.show()})}var Dr=`/* Tokens: --office-space-*, --office-color-swatch-gap, --office-border, --office-selected,
   --office-field-border-focus. */
:host {
	display: block;
	color: var(--office-foreground);
	font: var(--office-font-size-sm) / var(--office-line-height-tight) var(--office-font);
}
:host([hidden]) {
	display: none;
}
.grid {
	box-sizing: border-box;
	display: grid;
	gap: var(--office-space-1);
	padding: var(--office-space-1);
	width: max-content;
	/* In a pane narrower than the grid, the swatches shrink instead of overflowing it. */
	max-width: 100%;
}
.heading {
	padding: var(--office-space-0) var(--office-space-1);
	background: var(--office-selected);
	color: var(--office-foreground);
	font-weight: var(--office-font-weight-bold);
}
.cells {
	display: grid;
	grid-template-columns: repeat(var(--_columns, 10), minmax(0, var(--office-space-4)));
	gap: var(--office-color-swatch-gap);
}
/* The five variant rows sit flush under one another, as in Office. */
.variants {
	display: grid;
	gap: 0;
}
.swatch {
	box-sizing: border-box;
	width: 100%;
	aspect-ratio: 1;
	padding: 0;
	border: var(--office-border-width) solid var(--office-border);
	border-radius: 0;
	background: var(--swatch);
	cursor: pointer;
}
.swatch:hover:not(:disabled),
.swatch:focus-visible,
.swatch[aria-checked='true'] {
	outline: var(--office-space-0) solid var(--office-field-border-focus);
	outline-offset: var(--office-space-px);
	position: relative;
	z-index: 1;
}
.command {
	box-sizing: border-box;
	display: flex;
	align-items: center;
	width: 100%;
	min-height: var(--office-control-height-md);
	padding: 0 var(--office-space-2);
	border: 0;
	border-radius: var(--office-radius-sm);
	background: transparent;
	color: inherit;
	font: inherit;
	text-align: start;
	cursor: pointer;
}
.command:hover:not(:disabled),
.command:focus-visible,
.command[aria-checked='true'] {
	background: var(--office-selected);
	outline: none;
}
button:disabled {
	opacity: 0.4;
	cursor: not-allowed;
}
@media (forced-colors: active) {
	.swatch {
		forced-color-adjust: none;
		border-color: CanvasText;
	}
	.swatch:focus-visible,
	.swatch[aria-checked='true'] {
		outline-color: Highlight;
	}
}
`,$e=10,Or=class extends S{static styles=$(Dr);static properties={themeColors:{attribute:!1},themeNames:{attribute:!1},palette:{attribute:!1},selectedTheme:{attribute:!1},variantLabel:{attribute:!1},extraColors:{attribute:!1},standardColors:{attribute:!1},recentColors:{attribute:!1},recentLabel:{attribute:!1},value:{type:String},label:{type:String},noneLabel:{attribute:"none-label",type:String},automaticLabel:{attribute:"automatic-label",type:String},moreLabel:{attribute:"more-label",type:String},themeHeading:{attribute:"theme-heading",type:String},standardHeading:{attribute:"standard-heading",type:String},recentHeading:{attribute:"recent-heading",type:String},disabled:x};constructor(){super(),this.themeColors=null,this.themeNames=null,this.variantLabel=null,this.palette=null,this.selectedTheme=null,this.extraColors=[],this.standardColors=de,this.recentColors=[],this.recentLabel=null,this.value=null,this.label=null,this.noneLabel=null,this.automaticLabel=null,this.moreLabel=null,this.themeHeading="Theme Colors",this.standardHeading="Standard Colors",this.recentHeading="Recent Colors",this.disabled=!1}focus(e){let t=this.items();(t.find(i=>i.getAttribute("aria-checked")==="true")??t[0])?.focus(e)}items(){return[...this.renderRoot.querySelectorAll("button:not(:disabled)")]}pick(e,t,i,o={}){h(this.disabled)||W(this,"office-color-pick",{color:e,source:t,label:i,...o})}more(){h(this.disabled)||W(this,"office-color-more",{})}onKey(e){let t=this.items(),i=t.indexOf(e.target);if(i<0)return;let o=l=>({row:Number(l.dataset.row),column:Number(l.dataset.column)}),r=o(t[i]),a=l=>t.filter(d=>o(d).row===l),n=[...new Set(t.map(l=>o(l).row))],c=l=>{let d=n[n.indexOf(r.row)+l];if(d!==void 0)return a(d).reduce((u,m)=>Math.abs(o(m).column-r.column)<Math.abs(o(u).column-r.column)?m:u)},f=e.key==="ArrowRight"?t[i+1]:e.key==="ArrowLeft"?t[i-1]:e.key==="ArrowDown"?c(1):e.key==="ArrowUp"?c(-1):e.key==="Home"?t[0]:e.key==="End"?t.at(-1):void 0;["ArrowRight","ArrowLeft","ArrowDown","ArrowUp","Home","End"].includes(e.key)&&(!f&&(e.key==="ArrowDown"||e.key==="ArrowUp")||(e.preventDefault(),e.stopPropagation(),f?.focus()))}willUpdate(){this.setAttribute("role","group"),this.setAttribute("aria-label",this.label??"Colors")}render(){let e=h(this.disabled),t=this.value?N(this.value)??this.value:null,i=this.selectedTheme,o=(v,z,C)=>i?z==="theme"&&C===i.column&&v.variant?.kind===i.variant?.kind&&v.variant?.percent===i.variant?.percent:t===v.hex,r=0,a=(v,z,C,q)=>s`<button
				type="button"
				class="command"
				data-command=${z}
				data-row=${r++}
				data-column="0"
				role=${C===void 0?"button":"menuitemradio"}
				aria-checked=${C===void 0?b:String(C)}
				?disabled=${e}
				@click=${q}
				>${v}</button
			>`,n=(v,z,C)=>s`<button
				type="button"
				class="swatch"
				role="menuitemradio"
				data-color=${v.hex}
				data-source=${z}
				data-row=${r}
				data-column=${C}
				title=${v.label}
				aria-label=${v.label}
				aria-checked=${String(o(v,z,C))}
				style=${`--swatch:${N(v.hex)??"transparent"}`}
				?disabled=${e}
				@click=${()=>this.pick(v.hex,z,v.label,z==="theme"?{theme:{column:C,...v.variant?{variant:v.variant}:{}}}:z==="extra"?{index:C}:{})}
			></button>`,c=(v,z,C=$e)=>{let q=s`<div class="cells" data-cells=${z} style=${`--_columns:${C}`}
				>${v.map((P,E)=>P?n(P,z,E):s`<span></span>`)}</div
			>`;return r++,q},f=this.palette??Le(this.themeColors??void 0,this.themeNames??void 0),l=(this.extraColors??[]).slice(0,$e),d=this.palette?null:this.variantLabel,u=this.standardColors??de,m=v=>f.map(z=>{let C=z.variants[v];return C&&d?{...C,label:d(z.name,C.variant)}:C}),p=(this.recentColors??[]).map(v=>N(v)).filter(v=>!!v).slice(0,$e).map(v=>{let z=v.toUpperCase();return{hex:v,label:this.recentLabel?.(z)??z}}),y=this.automaticLabel,w=this.noneLabel,T=this.moreLabel;return s`<div class="grid" part="grid" @keydown=${this.onKey}
			>${y?a(y,"automatic",t==="automatic",()=>this.pick("automatic","automatic",y)):b}${w?a(w,"none",t==="none",()=>this.pick("none","none",w)):b}
			${f.length?s`<div class="heading">${this.themeHeading}</div>
							${c(f.map(v=>v.base),"theme",f.length)}
							<div class="variants"
								>${[0,1,2,3,4].map(v=>c(m(v),"theme",f.length))}</div
							>`:b}
			${l.length?c(l,"extra"):b}
			${u.length?s`<div class="heading">${this.standardHeading}</div> ${c(u,"standard")}`:b}
			${p.length?s`<div class="heading">${this.recentHeading}</div> ${c(p,"recent")}`:b}
			${T?a(T,"more",void 0,()=>this.more()):b}</div
		>`}},Es=k("office-ui-color-grid",()=>Or),Pr=`/* Tokens: --office-space-*, --office-border, --office-field-*, --office-foreground. */
:host {
	display: block;
	color: var(--office-foreground);
	font: var(--office-font-size-sm) / var(--office-line-height-tight) var(--office-font);
}
:host([hidden]) {
	display: none;
}
.custom {
	display: flex;
	flex-wrap: wrap;
	gap: var(--office-space-4);
	align-items: flex-start;
}
.picker {
	display: flex;
	gap: var(--office-space-3);
}
/* Hue runs across; saturation falls to grey at the bottom, as in Office. */
.square {
	position: relative;
	width: calc(var(--office-space-4) * 13);
	height: calc(var(--office-space-4) * 10);
	border: var(--office-border-width) solid var(--office-border);
	background:
		linear-gradient(to top, hsl(0 0% 50%), hsl(0 0% 50% / 0)),
		linear-gradient(
			to right,
			hsl(0 100% 50%),
			hsl(60 100% 50%),
			hsl(120 100% 50%),
			hsl(180 100% 50%),
			hsl(240 100% 50%),
			hsl(300 100% 50%),
			hsl(360 100% 50%)
		);
	cursor: crosshair;
	touch-action: none;
}
:host(:dir(rtl)) .square {
	background:
		linear-gradient(to top, hsl(0 0% 50%), hsl(0 0% 50% / 0)),
		linear-gradient(
			to left,
			hsl(0 100% 50%),
			hsl(60 100% 50%),
			hsl(120 100% 50%),
			hsl(180 100% 50%),
			hsl(240 100% 50%),
			hsl(300 100% 50%),
			hsl(360 100% 50%)
		);
}
.cross {
	position: absolute;
	box-sizing: border-box;
	width: var(--office-space-3);
	height: var(--office-space-3);
	margin: calc(var(--office-space-3) / -2);
	border: var(--office-space-0) solid var(--office-foreground);
	border-radius: 50%;
	box-shadow: 0 0 0 var(--office-space-px) var(--office-surface);
	pointer-events: none;
}
.slider {
	position: relative;
	width: var(--office-space-4);
	height: calc(var(--office-space-4) * 10);
	border: var(--office-border-width) solid var(--office-border);
	background: linear-gradient(to top, hsl(0 0% 0%), var(--_pure), hsl(0 0% 100%));
	cursor: ns-resize;
	touch-action: none;
}
.thumb {
	position: absolute;
	inset-inline: calc(var(--office-space-1) * -1);
	height: var(--office-space-1);
	margin-top: calc(var(--office-space-1) / -2);
	border: var(--office-border-width) solid var(--office-foreground);
	background: var(--office-surface);
	pointer-events: none;
}
.square:focus-visible,
.slider:focus-visible {
	outline: var(--office-space-0) solid var(--office-field-border-focus);
	outline-offset: var(--office-space-0);
}
.fields {
	display: grid;
	grid-template-columns: auto auto;
	gap: var(--office-space-1) var(--office-space-3);
	align-content: start;
}
label {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--office-space-2);
}
.hex,
.preview {
	grid-column: 1 / -1;
}
input {
	box-sizing: border-box;
	width: calc(var(--office-space-4) * 4);
	min-height: var(--office-control-height-md);
	padding: 0 var(--office-space-1);
	border: var(--office-border-width) solid var(--office-field-border);
	border-radius: var(--office-radius-sm);
	background: var(--office-field-background);
	color: inherit;
	font: inherit;
}
.hex input {
	width: calc(var(--office-space-4) * 6);
}
input:focus-visible {
	outline: none;
	border-color: var(--office-field-border-focus);
}
input[aria-invalid='true'] {
	border-color: var(--office-danger);
}
.preview {
	display: grid;
	grid-template-columns: auto 1fr;
	align-items: center;
	gap: 0 var(--office-space-2);
	margin-top: var(--office-space-2);
}
.swatch {
	grid-column: 2;
	height: var(--office-space-5);
	border: var(--office-border-width) solid var(--office-border);
	background: var(--_swatch);
}
.swatch[data-preview='current'] {
	border-top: 0;
}
.preview span:first-child {
	grid-row: 1;
}
.preview span:last-child {
	grid-row: 2;
	grid-column: 1;
}
[aria-disabled='true'],
input:disabled {
	opacity: 0.4;
	cursor: not-allowed;
}
@media (forced-colors: active) {
	.square,
	.slider,
	.swatch {
		forced-color-adjust: none;
		border-color: CanvasText;
	}
}
`,O=255,Mr=[["red","Red"],["green","Green"],["blue","Blue"],["hue","Hue"],["sat","Sat"],["lum","Lum"]],U=(e,t=1)=>Math.min(t,Math.max(0,e)),Rr=class extends S{static styles=$(Pr);static properties={value:{type:String,noAccessor:!0},current:{type:String},label:{type:String},disabled:x,hsl:{state:!0},typed:{state:!0},bad:{state:!0}};constructor(){super(),this.current=null,this.label=null,this.disabled=!1,this.hsl={h:0,s:0,l:0},this.typed=null,this.bad=null}get value(){let{r:e,g:t,b:i}=ce(this.hsl.h,this.hsl.s,this.hsl.l);return`#${G(e)}${G(t)}${G(i)}`.toLowerCase()}set value(e){let t=N(e??"");if(!t||t===this.value)return;let i=le(t);this.hsl=Y(i.r,i.g,i.b),this.typed=null,this.bad=null}set(e){h(this.disabled)||(this.hsl={...this.hsl,...e},this.typed=null,this.bad=null,W(this,"office-color-change",{color:this.value}))}fromSquare(e){let t=e.currentTarget.getBoundingClientRect();!t.width||!t.height||this.set({h:U((e.clientX-t.left)/t.width)*359.999,s:1-U((e.clientY-t.top)/t.height)})}fromSlider(e){let t=e.currentTarget.getBoundingClientRect();t.height&&this.set({l:1-U((e.clientY-t.top)/t.height)})}drag(e){return t=>{if(h(this.disabled)||t.button>0)return;let i=t.currentTarget;i.setPointerCapture?.(t.pointerId),i.focus(),e.call(this,t);let o=a=>e.call(this,a),r=()=>{i.removeEventListener("pointermove",o),i.removeEventListener("pointerup",r),i.removeEventListener("pointercancel",r)};i.addEventListener("pointermove",o),i.addEventListener("pointerup",r),i.addEventListener("pointercancel",r)}}squareKey(e){let t=e.shiftKey?10:1,{h:i,s:o}=this.hsl,r=e.key==="ArrowRight"?{h:U(i+t*(360/O),359.999)}:e.key==="ArrowLeft"?{h:U(i-t*(360/O),359.999)}:e.key==="ArrowUp"?{s:U(o+t/O)}:e.key==="ArrowDown"?{s:U(o-t/O)}:e.key==="Home"?{h:0}:e.key==="End"?{h:359.999}:void 0;r&&(e.preventDefault(),e.stopPropagation(),this.set(r))}sliderKey(e){let t=(e.shiftKey?10:1)/O,{l:i}=this.hsl,o=e.key==="ArrowUp"||e.key==="ArrowRight"?U(i+t):e.key==="ArrowDown"||e.key==="ArrowLeft"?U(i-t):e.key==="Home"?0:e.key==="End"?1:void 0;o!==void 0&&(e.preventDefault(),e.stopPropagation(),this.set({l:o}))}channels(){let{r:e,g:t,b:i}=ce(this.hsl.h,this.hsl.s,this.hsl.l);return{red:e,green:t,blue:i,hue:Math.round(this.hsl.h/360*O),sat:Math.round(this.hsl.s*O),lum:Math.round(this.hsl.l*O)}}onChannel(e,t){let i=t.target,o=Number(i.value);if(h(this.disabled))return;if(i.value.trim()===""||!Number.isInteger(o)||o<0||o>O){this.bad=e;return}if(e==="hue")return this.set({h:Math.min(359.999,o/O*360)});if(e==="sat")return this.set({s:o/O});if(e==="lum")return this.set({l:o/O});let r={...this.channels(),[e]:o},a=Y(r.red,r.green,r.blue);this.set(a.s===0?{...a,h:this.hsl.h}:a)}onHex(e){if(h(this.disabled))return;let t=e.target.value,i=/^#?[0-9a-f]{6}$/i.test(t.trim())?N(t):void 0;if(!i){this.typed=t;return}let o=le(i);this.set(Y(o.r,o.g,o.b))}get valid(){return this.typed===null&&this.bad===null}willUpdate(){this.setAttribute("role","group"),this.setAttribute("aria-label",this.label??"Custom color")}render(){let e=h(this.disabled),{h:t,s:i,l:o}=this.hsl,r=this.channels(),a=this.value,n=N(this.current??"");return s`<div class="custom" part="custom">
			<div class="picker">
				<div
					class="square"
					role="slider"
					tabindex=${e?-1:0}
					aria-label="Hue and saturation"
					aria-valuemin="0"
					aria-valuemax=${O}
					aria-valuenow=${r.hue}
					aria-valuetext=${`Hue ${r.hue}, saturation ${r.sat}`}
					aria-disabled=${String(e)}
					@pointerdown=${this.drag(this.fromSquare)}
					@keydown=${this.squareKey}
					><span
						class="cross"
						style=${`inset-inline-start:${t/360*100}%;top:${(1-i)*100}%`}
					></span
				></div>
				<div
					class="slider"
					role="slider"
					tabindex=${e?-1:0}
					aria-label="Luminance"
					aria-orientation="vertical"
					aria-valuemin="0"
					aria-valuemax=${O}
					aria-valuenow=${r.lum}
					aria-disabled=${String(e)}
					style=${`--_pure:hsl(${t} ${i*100}% 50%)`}
					@pointerdown=${this.drag(this.fromSlider)}
					@keydown=${this.sliderKey}
					><span class="thumb" style=${`top:${(1-o)*100}%`}></span
				></div>
			</div>
			<div class="fields">
				<label class="hex"
					><span>Hex</span
					><input
						type="text"
						maxlength="7"
						spellcheck="false"
						data-color-field="hex"
						placeholder="#RRGGBB"
						aria-invalid=${String(this.typed!==null)}
						.value=${this.typed??a.toUpperCase()}
						?disabled=${e}
						@input=${this.onHex}
				/></label>
				${Mr.map(([c,f])=>s`<label
							><span>${f}</span
							><input
								type="number"
								min="0"
								max=${O}
								step="1"
								data-color-field=${c}
								aria-invalid=${String(this.bad===c)}
								.value=${String(r[c])}
								?disabled=${e}
								@input=${l=>this.onChannel(c,l)}
						/></label>`)}
				<div class="preview" aria-hidden="true">
					<span>New</span>
					<span class="swatch" data-preview="new" style=${`--_swatch:${a}`}></span>
					<span
						class="swatch"
						data-preview="current"
						style=${`--_swatch:${n??"transparent"}`}
					></span>
					<span>Current</span>
				</div>
			</div>
		</div>`}},Ts=k("office-ui-color-custom",()=>Rr),qr=`:host {
	display: none;
	position: fixed;
	inset: 0;
	/* Above popovers and the File backstage the job is started from. */
	z-index: calc(var(--office-z-popover) + 100);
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
	gap: var(--office-space-3);
	width: min(calc(100vw - 2 * var(--office-space-4)), 24rem);
	padding: var(--office-space-5);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-lg);
	background: var(--office-popover);
	color: var(--office-popover-foreground);
	box-shadow: var(--office-shadow-lg);
	font-family: var(--office-font);
}
h2 {
	margin: 0;
	font-size: var(--office-font-size);
	font-weight: 600;
}
.track {
	height: var(--office-space-2-5);
	overflow: hidden;
	border-radius: var(--office-radius-full);
	background: var(--office-selected);
}
.fill {
	height: 100%;
	border-radius: inherit;
	background: var(--office-accent);
	transition: width 300ms ease-out;
}
.row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--office-space-2);
	font-size: var(--office-font-size-xs);
	color: var(--office-muted-foreground);
}
.percent {
	font-variant-numeric: tabular-nums;
}
.actions {
	display: flex;
	justify-content: flex-end;
}
button {
	box-sizing: border-box;
	min-height: var(--office-control-height-lg);
	padding: var(--office-space-1-5) var(--office-space-3-5);
	border: var(--office-border-width) solid var(--office-border);
	border-radius: var(--office-radius-md);
	background: var(--office-surface);
	color: var(--office-foreground);
	font: 500 var(--office-font-size) / 1.2 var(--office-font);
	cursor: pointer;
}
button:hover {
	background: var(--office-selected);
}
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
@media (prefers-reduced-motion: reduce) {
	.fill {
		transition: none;
	}
}
@media (pointer: coarse) {
	button {
		min-height: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	.fill {
		background: Highlight;
	}
	.track {
		border: var(--office-border-width) solid CanvasText;
	}
}
`;function Ir(e){return Number.isFinite(e)?Math.min(100,Math.max(0,Math.round(e))):0}var _r=class extends S{static cancelEvent="office-progress-cancel";static testIdPrefix="office-progress";static styles=$(qr);model={open:!1,title:"",progress:0,status:""};wasOpen=!1;returnFocus=null;constructor(){super(),this.addEventListener("keydown",e=>this.onKey(e)),this.addEventListener("mousedown",e=>this.onPress(e))}get state(){return this.model}set state(e){this.model=e,this.requestUpdate("state")}get cancelButton(){return this.renderRoot.querySelector("button")}onKey(e){this.model.open&&(e.key==="Tab"||e.key==="Escape")&&(e.preventDefault(),e.stopPropagation(),this.cancelButton?.focus())}onPress(e){if(!this.model.open)return;let t=this.cancelButton;t&&e.composedPath().includes(t)||e.preventDefault()}cancel(){this.fire(this.constructor.cancelEvent,{})}willUpdate(){this.toggleAttribute("open",this.model.open)}updated(e){let t=this.model.open;if(t&&!this.wasOpen){let i=X(this.ownerDocument);this.returnFocus=i&&i!==this.ownerDocument.body?i:null,this.cancelButton?.focus()}else if(!t&&this.wasOpen){let i=this.returnFocus;this.returnFocus=null,i?.focus?.()}this.wasOpen=t}render(){let{testIdPrefix:e}=this.constructor,t=this.model;if(!t.open)return s``;let i=Ir(t.progress);return s`
			<div class="backdrop"></div>
			<div
				class="box"
				role="dialog"
				aria-modal="true"
				aria-labelledby="title"
				aria-describedby="status"
				data-testid="${e}-dialog"
			>
				<h2 id="title">${t.title}</h2>
				<div
					class="track"
					role="progressbar"
					aria-labelledby="title"
					aria-valuemin="0"
					aria-valuemax="100"
					aria-valuenow=${i}
					data-testid="${e}-bar"
				>
					<div class="fill" style="width:${i}%"></div>
				</div>
				<div class="row">
					<span id="status" aria-live="polite">${t.status}</span>
					<span class="percent" aria-hidden="true">${i}%</span>
				</div>
				<div class="actions">
					<button type="button" data-testid="${e}-cancel" @click=${()=>this.cancel()}
						>${t.cancelLabel??"Cancel"}</button
					>
				</div>
			</div>
		`}},Ls=k("office-ui-progress-dialog",()=>_r),Ur=`:host {
	display: contents;
}
:host([hidden]) {
	display: none !important;
}
.body {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-3);
	width: min(calc(100vw - 4 * var(--office-space-4)), 28rem);
	font-family: var(--office-font);
	font-size: var(--office-font-size);
	color: var(--office-popover-foreground);
}
p {
	margin: 0;
}
.description {
	color: var(--office-foreground);
}
.hint {
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-sm);
}
.error {
	color: var(--office-danger);
	font-size: var(--office-font-size-sm);
}
.tabs {
	display: flex;
	gap: var(--office-space-1);
	border-bottom: var(--office-border-width) solid var(--office-border);
}
.tab {
	min-width: 0;
	min-height: var(--office-control-height);
	margin-bottom: calc(-1 * var(--office-border-width));
	padding: var(--office-space-1) var(--office-space-3);
	border: 0;
	border-bottom: var(--office-border-width-thick) solid transparent;
	border-radius: 0;
	background: none;
	color: var(--office-muted-foreground);
}
.tab[aria-selected='true'] {
	border-bottom-color: var(--office-accent);
	color: var(--office-foreground);
	font-weight: 600;
}
.field {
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
input:focus-visible,
button:focus-visible {
	outline: var(--office-focus-width) solid var(--office-ring);
	outline-offset: var(--office-focus-offset);
}
.copy-row {
	display: flex;
	gap: var(--office-space-2);
}
.copy-row input {
	flex: 1;
	min-width: 0;
}
.status {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--office-space-2);
}
.dot {
	width: 0.625rem;
	height: 0.625rem;
	border-radius: 50%;
	background: var(--office-muted-foreground);
}
.status[data-status='connected'] .dot {
	background: var(--office-accent);
}
.status[data-status='connecting'] .dot,
.status[data-status='disconnected'] .dot {
	background: var(--office-warning);
}
.status[data-status='error'] .dot {
	background: var(--office-danger);
}
.count {
	margin-inline-start: auto;
	color: var(--office-muted-foreground);
	font-size: var(--office-font-size-sm);
}
.details {
	display: grid;
	grid-template-columns: auto 1fr;
	gap: var(--office-space-1) var(--office-space-3);
	margin: 0;
	font-size: var(--office-font-size-sm);
}
.details dt {
	color: var(--office-muted-foreground);
}
.details dd {
	margin: 0;
	overflow-wrap: anywhere;
}
.people {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
}
.people ul {
	display: flex;
	flex-direction: column;
	gap: var(--office-space-1);
	max-height: 12rem;
	margin: 0;
	padding: 0;
	overflow: auto;
	list-style: none;
}
.people li {
	display: flex;
	align-items: center;
	gap: var(--office-space-2);
}
.avatar {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	flex: none;
	width: 1.75rem;
	height: 1.75rem;
	border-radius: 50%;
	background: var(--share-person);
	color: var(--office-app-brand-foreground);
	font-size: var(--office-font-size-xs);
	font-weight: 600;
}
.you {
	color: var(--office-muted-foreground);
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
button:disabled {
	opacity: 0.5;
	cursor: default;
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
button.primary:hover:not(:disabled),
button.danger:hover {
	opacity: 0.9;
}
.copy {
	min-width: 0;
}
@media (pointer: coarse), (max-width: 767px) {
	button {
		min-height: var(--office-target-size-touch);
	}
}
@media (forced-colors: active) {
	.avatar,
	.dot {
		forced-color-adjust: none;
	}
	button,
	button.primary,
	button.danger {
		border-color: ButtonText;
		background: ButtonFace;
		color: ButtonText;
	}
	.tab[aria-selected='true'] {
		border-bottom-color: Highlight;
	}
}
`,Hr=class extends S{static startEvent="office-share-start";static stopEvent="office-share-stop";static closeEvent="office-share-close";static styles=$(Ur);static properties={open:x,state:{attribute:!1},defaults:{attribute:!1},invitation:{type:String},location:{attribute:!1},labels:{attribute:!1},error:{type:String},note:{type:String},noServer:{attribute:"no-server",...x},roomPrefix:{attribute:"room-prefix",type:String},view:{state:!0},fields:{state:!0},joinText:{state:!0},copied:{state:!0}};sessionServer=null;wasOpen=!1;constructor(){super(),this.open=!1,this.state=fe,this.defaults={},this.invitation="",this.location=null,this.labels={},this.error="",this.note="",this.noServer=!1,this.roomPrefix="room",this.view="create",this.fields={roomId:"",userName:"",serverUrl:""},this.joinText="",this.copied=!1}get text(){return{...Ae.en,...this.labels}}willUpdate(){if(this.open&&!this.wasOpen){let e=this.defaults??{};this.fields={roomId:e.roomId||Oe(this.roomPrefix||"room"),userName:e.userName??"",serverUrl:e.serverUrl??""},this.joinText=this.invitation,this.view=this.invitation?"join":"create",this.copied=!1}this.wasOpen=this.open,this.state?.active||(this.sessionServer=null)}formOptions(){return this.view==="join"?qe({invitation:this.joinText,userName:this.fields.userName,serverUrl:this.fields.serverUrl}):Re(this.fields)}invitationLink(){let e=this.state?.roomId;if(!this.state?.active||!e)return"";let t=this.sessionServer??this.defaults?.serverUrl??"",i=this.location??this.ownerDocument.defaultView?.location;return Me({roomId:e,serverUrl:t},i?{origin:i.origin,pathname:i.pathname}:void 0)}submit(e){e.preventDefault();let t=this.formOptions();t&&(this.sessionServer=t.serverUrl??"",this.fire(this.constructor.startEvent,{options:t}))}close(){this.open=!1,this.fire(this.constructor.closeEvent,{})}async copy(){let e=this.invitationLink();try{await this.ownerDocument.defaultView?.navigator.clipboard.writeText(e),this.copied=!0}catch{this.renderRoot.querySelector(".link input")?.select()}}edit(e,t){this.fields={...this.fields,[e]:t.target.value}}status(){return Ce(this.state??fe,this.text)}field(e,t,i=""){return s`<label class="field"
			><span>${e}</span
			><input
				type="text"
				data-key=${t}
				autocomplete="off"
				spellcheck="false"
				maxlength=${t==="roomId"?128:256}
				placeholder=${i}
				.value=${this.fields[t]}
				@input=${o=>this.edit(t,o)}
		/></label>`}renderForm(){let e=this.text,t=this.fields.roomId.trim(),i=this.view==="create"&&t.length>0&&!De(t),o=this.view==="join"&&Pe(this.joinText).kind==="missing-secret",r=this.formOptions()!==null,a=(n,c)=>s`<button
				type="button"
				role="tab"
				class="tab"
				data-view=${n}
				aria-selected=${String(this.view===n)}
				@click=${()=>this.view=n}
				>${c}</button
			>`;return s`<form class="body" @submit=${n=>this.submit(n)}>
			<p class="description">${e.description}</p>
			<div class="tabs" role="tablist">${a("create",e.createTab)}${a("join",e.joinTab)}</div>
			${this.view==="join"?s`<label class="field"
							><span>${e.invitation}</span
							><input
								type="text"
								data-key="invitation"
								autocomplete="off"
								spellcheck="false"
								placeholder=${e.invitationPlaceholder}
								.value=${this.joinText}
								@input=${n=>this.joinText=n.target.value}
						/></label>`:this.field(e.roomName,"roomId")}${i?s`<p class="error" role="alert">${e.invalidRoom}</p>`:b}${o?s`<p class="error" role="alert">${e.missingKey}</p>`:b}
			${this.field(e.yourName,"userName")}
			${this.noServer?b:s`${this.field(e.serverUrl,"serverUrl",e.serverPlaceholder)}<p class="hint"
								>${e.serverHint}</p
							>`}
			${this.error?s`<p class="error" role="alert">${this.error}</p>`:b}
			${this.note?s`<p class="hint">${this.note}</p>`:b}
			<div class="actions">
				<button type="button" class="cancel" @click=${()=>this.close()}>${e.cancel}</button
				><button type="submit" class="primary" data-share="start" ?disabled=${!r}
					>${this.view==="join"?e.join:e.start}</button
				>
			</div>
		</form>`}renderActive(){let e=this.text,t=this.state,i=t.people??[],o=this.sessionServer??this.defaults?.serverUrl??"";return s`<div class="body">
			<p class="status" role="status" data-status=${t.status}
				><span class="dot" aria-hidden="true"></span>${this.status()}<span class="count"
					>${e.peopleCount.replace("{count}",String(i.length))}</span
				></p
			>
			<div class="link field">
				<span>${e.link}</span>
				<div class="copy-row">
					<input type="text" readonly aria-label=${e.link} .value=${this.invitationLink()} /><button
						type="button"
						class="copy"
						@click=${()=>{this.copy()}}
						>${this.copied?e.copied:e.copy}</button
					>
				</div>
				<p class="hint">${e.linkHint}</p>
			</div>
			<dl class="details">
				<dt>${e.session}</dt>
				<dd><code>${t.roomId??""}</code></dd>
				<dt>${e.server}</dt>
				<dd>${o?s`<code>${o}</code>`:e.noServer}</dd>
			</dl>
			<div class="people">
				<span class="people-label">${e.people}</span>
				<ul aria-label=${e.people}>
					${i.map(r=>s`<li
								><span
									class="avatar"
									aria-hidden="true"
									style=${`--share-person:${r.color||"var(--office-accent)"}`}
									>${ee(r.name)}</span
								><span class="name">${r.name}</span
								>${r.self?s`<span class="you">${e.you}</span>`:b}</li
							>`)}
				</ul>
			</div>
			${this.error?s`<p class="error" role="alert">${this.error}</p>`:b}
			${this.note?s`<p class="hint">${this.note}</p>`:b}
			<div class="actions">
				<button
					type="button"
					class="danger"
					data-share="stop"
					@click=${()=>this.fire(this.constructor.stopEvent,{})}
					>${e.stop}</button
				><button type="button" class="primary" @click=${()=>this.close()}>${e.close}</button>
			</div>
		</div>`}render(){J(this.ownerDocument.defaultView?.customElements);let e=this.text,t=!!this.state?.active;return s`<office-ui-dialog
			?open=${this.open}
			heading=${t?e.activeTitle:e.title}
			close-label=${e.close}
			@office-dialog-close=${i=>{i.stopPropagation(),this.close()}}
			>${t?this.renderActive():this.renderForm()}</office-ui-dialog
		>`}},Ds=k("office-ui-share-dialog",()=>Hr),Fr={proofing:{id:"proofing",label:"Proofing",description:"Change how {product} corrects and formats your text.",reason:"Not available yet. Needs rich text formatting."},language:{id:"language",label:"Language",description:"Set the Office Language Preferences.",reason:"Not available yet. The display language is fixed."},accessibility:{id:"accessibility",label:"Accessibility",description:"Make {product} easier to work with.",reason:"Not available yet. There are no accessibility settings to change."},advanced:{id:"advanced",label:"Advanced",description:"Advanced options for working with {product}.",reason:"Not available yet. The editing behaviour is fixed."},ribbon:{id:"ribbon",label:"Customize Ribbon",description:"Customize the Ribbon and keyboard shortcuts.",reason:"Not available yet. The ribbon layout is fixed."}};function xt(e,t){return e.t(t).replace("{product}",e.product)}function Os(e,t,i={}){let o=Fr[t];return{id:o.id,label:e.t(o.label),description:xt(e,i.description??o.description),sections:[],disabled:xt(e,i.reason??o.reason)}}function Ps(e,t={}){let{t:i}=e;return{id:"ui",title:i("User Interface options"),controls:[{kind:"toggle",key:"miniToolbar",label:i("Show Mini Toolbar on selection"),disabled:i("Not available yet. Needs rich text formatting.")},{kind:"toggle",key:"livePreview",label:t.livePreview??i("Enable Live Preview"),...!t.livePreview&&{disabled:i("Not available yet. Styles are applied on click; hover previews are not drawn yet.")}},{kind:"select",key:"screenTips",label:i("ScreenTip style"),choices:[{value:"descriptions",label:i("Show feature descriptions in ScreenTips")}],disabled:i("Not available yet. ScreenTips always describe the command.")}]}}function Ms(e,t,i){return{id:"personalize",title:e.t("Personalize your copy of Microsoft Office"),...i?{description:i}:{},controls:t}}function Rs(e){let{t}=e;return{ok:t("OK"),cancel:t("Cancel"),reset:t("Reset all options"),categories:t("Categories"),close:t("Close")}}var qs=`position:fixed;transform:translate(-50%,-30%);min-width:${D("--office-icon-size")};padding:${D("--office-space-px")} ${D("--office-space-1")};border:${D("--office-border-width")} solid ${D("--office-keytip-border")};border-radius:${D("--office-radius-xs")};background:${D("--office-keytip-background")};color:${D("--office-keytip-foreground")};font:${D("--office-font-weight-bold")} ${D("--office-font-size-xs")}/${D("--office-icon-size")} ${D("--office-font")};text-align:center;box-shadow:${D("--office-shadow-sm")}`;var Se=(e,t)=>e.some(i=>i.startsWith(t)||t.startsWith(i));function Is(e,t){let i=[];for(let o of e)o.key&&!Se(i,o.key)?i.push(o.key):o.key="";for(let o of e.filter(r=>!r.key)){let r=t(o).toUpperCase().replace(/[^A-Z0-9]/g,"")||"ZZ",a="";for(let n=0;n<r.length&&!a;n++)for(let c=n+1;c<r.length&&!a;c++){let f=r[n]+r[c];Se(i,f)||(a=f)}for(let n=10;!a;n++)Se(i,String(n))||(a=String(n));i.push(a),o.key=a}}function _s(e,t,i,o){let r=e.ownerDocument,a=t.map(l=>{let d=r.createElement("span");d.className=o,d.textContent=l.key,d.setAttribute("aria-hidden","true");let u=l.element.getBoundingClientRect();return d.style.position="fixed",d.style.left=`${u.left+u.width/2}px`,d.style.top=`${u.bottom-10}px`,e.append(d),{node:d,target:l}}),n="",c=()=>{for(let{node:l}of a)l.remove();e.removeEventListener("keydown",f,!0),e.removeEventListener("pointerdown",c,!0),i()};function f(l){if(l.key==="Alt"||l.key==="Shift")return;if(l.preventDefault(),l.stopPropagation(),l.key==="Escape"||l.ctrlKey||l.metaKey)return c();n+=l.key.toUpperCase();let d=a.filter(({target:m})=>m.key.startsWith(n));if(!d.length)return c();for(let{node:m,target:p}of a)m.hidden=!p.key.startsWith(n);let u=d.find(({target:m})=>m.key===n);u&&(c(),u.target.activate())}return e.addEventListener("keydown",f,!0),e.addEventListener("pointerdown",c,!0),c}var Nr=`/* In the top layer the panel is a popover: drop the UA's centring inset, margin and colour. */
.ribbon-popover.ribbon-overflow-panel:where([popover]) {
	inset: auto;
	margin: 0;
	color: inherit;
}
.ribbon-popover.ribbon-overflow-panel {
	box-sizing: border-box;
	display: flex;
	max-width: calc(100vw - 12px);
	overflow-x: auto;
	overscroll-behavior-x: contain;
	scrollbar-width: thin;
}

.ribbon-scroll-more {
	position: sticky;
	right: 0;
	z-index: 2;
	flex: none;
	align-self: center;
	margin-left: auto;
	width: 28px;
	height: 40px;
	padding: 0;
	border: 1px solid var(--office-border, #c8c6c4);
	border-radius: 4px;
	background: var(--office-background, #fff);
	color: var(--office-foreground, #201f1e);
	font-size: 20px;
	line-height: 1;
	cursor: pointer;
}
/* A fade into the chevron: content scrolling under it dims out instead of being cut off by the box. */
.ribbon-scroll-more::before {
	content: '';
	position: absolute;
	top: -1px;
	right: calc(100% + 1px);
	bottom: -1px;
	width: 32px;
	background: linear-gradient(to right, transparent, var(--office-background, #fff));
	pointer-events: none;
}

@media (pointer: coarse) {
	.ribbon-scroll-more {
		width: var(--office-target-size-touch, 44px);
		height: var(--office-target-size-touch, 44px);
	}
	/* The ribbon grows to fit 44px targets instead of clipping them. */
	.ribbon-panel {
		height: auto !important;
		min-height: 104px;
		-webkit-overflow-scrolling: touch;
	}
	.ribbon-panel .ribbon-group button,
	.ribbon-panel .ribbon-group select,
	.ribbon-panel .ribbon-group input,
	.ribbon-panel .ribbon-group .ribbon-overflow-button {
		min-width: var(--office-target-size-touch, 44px);
		min-height: var(--office-target-size-touch, 44px);
	}
}
`,kt="office-ui-ribbon-touch-style",$t="ribbon-scroll-more";function Et(e){let t=e.getRootNode(),i=e.ownerDocument??e,o=t instanceof ShadowRoot?t:i.head;if(!o||o.querySelector(`#${kt}`))return;let r=i.createElement("style");r.id=kt,r.textContent=Nr,o.append(r)}function St(e,t="More"){if(e.querySelector(`:scope > .${$t}`)?.remove(),e.hidden||e.scrollWidth<=e.clientWidth+1)return;Et(e);let i=e.ownerDocument,o=typeof t=="function"?t(e):t,r=i.createElement("button");r.type="button",r.className=$t,r.setAttribute("aria-label",o),r.title=o,r.textContent="\u203A",r.addEventListener("mousedown",a=>a.preventDefault()),r.addEventListener("click",()=>{let a=e.scrollWidth-e.clientWidth-2,n=e.scrollLeft>=a?0:e.scrollLeft+e.clientWidth*.8;e.scrollTo({left:n,behavior:"smooth"})}),e.append(r)}function Us(e){let t,i;function o(l){let d=l.ownerDocument,u=d.createElement("button");u.type="button",u.className="ribbon-overflow-button ribbon-large",u.setAttribute("aria-haspopup","true");let m=e.groupIcons[l.dataset.label??""]??e.fallbackIcon;return u.append(e.icon(d,m,28),d.createElement("span"),e.icon(d,"caret",12)),u.addEventListener("mousedown",p=>p.preventDefault()),u.addEventListener("click",()=>r(l,u)),u}function r(l,d){let u=d.getAttribute("aria-expanded")==="true";if(t?.(),u)return;let m=l.closest(e.ribbon);if(!m)return;let p=l.ownerDocument,y=p.createElement("div");y.className="ribbon-popover ribbon-overflow-panel";let w=p.createElement("div");w.className=`${l.className} ribbon-overflow-content`,w.dataset.label=l.dataset.label??"",w.dataset.caption=l.dataset.caption??"",w.setAttribute("role","group"),w.setAttribute("aria-label",l.getAttribute("aria-label")??""),e.naturalWidth&&(w.style.width=`${l.dataset.natural??200}px`);let T=[...l.children].filter(E=>E!==d);w.append(...T),y.append(w),m.append(y),e.naturalWidth&&a(w),Ye(y),Je(y,d.getBoundingClientRect()),St(y,e.moreLabel),d.setAttribute("aria-expanded","true");let v=X(p);(!v||v===p.body)&&d.focus({preventScroll:!0}),i=y;let z=E=>{let L=E.composedPath();!L.some(H=>H instanceof HTMLElement&&H.classList.contains("ribbon-popover"))&&!L.includes(d)&&t?.()},C=()=>[y.getRootNode(),p].some(E=>[...E.querySelectorAll(".ribbon-popover")].some(L=>L!==y&&!L.hidden)),q=E=>{E.key==="Escape"&&(C()||E.composedPath().some(L=>L!==y&&L instanceof Element&&L.matches(".ribbon-popover"))||(E.preventDefault(),E.stopPropagation(),t?.(),d.focus()))};y.addEventListener("click",E=>{let L=E.target.closest(e.command),H=L?.getAttribute("aria-haspopup");L&&(!H||H==="false")&&setTimeout(()=>t?.(),0)});let P=()=>t?.();p.addEventListener("pointerdown",z,!0),p.addEventListener("keydown",q,!0),p.defaultView?.addEventListener("resize",P),t=()=>{p.removeEventListener("pointerdown",z,!0),p.removeEventListener("keydown",q,!0),p.defaultView?.removeEventListener("resize",P);let E=X(p),L=ue(E??void 0,y);l.prepend(...T),Xe(y),y.remove(),L&&d.focus({preventScroll:!0}),d.removeAttribute("aria-expanded"),t=i=void 0}}function a(l){l.scrollWidth>l.clientWidth&&(l.style.width=`${l.scrollWidth}px`);let d=(l.ownerDocument.defaultView?.innerWidth??1024)-32;for(;l.scrollHeight>l.clientHeight+1;){let u=l.offsetWidth;if(u>=d||(l.style.width=`${Math.min(d,u+24)}px`,l.offsetWidth<=u))break}}function n(l){let d=l.ownerDocument.createElement("span");d.className="ribbon-caption-sizer",l.append(d);for(let u of l.querySelectorAll(":scope > .ribbon-group")){d.textContent=u.dataset.caption??"";let m=u.querySelector(":scope > .ribbon-launcher")?32:12;u.style.minWidth=`${Math.ceil(d.offsetWidth)+m}px`}d.remove()}function c(l){if(l.hidden||!l.clientWidth||(Et(l),l.querySelector(":scope > .ribbon-scroll-more")?.remove(),t&&l.dataset.fittedWidth===String(l.clientWidth)))return;l.dataset.fittedWidth=String(l.clientWidth),t?.(),e.reserveCaptions&&n(l);for(let w of l.querySelectorAll(".ribbon-group[data-collapsed]"))w.removeAttribute("data-collapsed");let d=[...l.querySelectorAll(":scope > .ribbon-group")].filter(w=>w.offsetWidth>0);if(e.naturalWidth)for(let w of d)w.dataset.natural=String(Math.ceil(w.offsetWidth));let u=[...d].reverse(),m=e.groupPriority,p=e.preferExpanded,y=w=>(p?.(w,l)?1e6:0)+(m?.(w)??0);(m||p)&&u.sort((w,T)=>y(w)-y(T));for(let w of u){if(l.scrollWidth<=l.clientWidth)break;let T=w.offsetWidth,v=w.querySelector(":scope > .ribbon-overflow-button");v||(v=o(w),w.append(v));let z=w.dataset.caption??w.dataset.label??"",C=v.querySelector("span");e.setCaption?e.setCaption(C,z):C.textContent=z,v.setAttribute("aria-label",z),v.title=z,w.setAttribute("data-collapsed",""),w.offsetWidth>=T&&w.removeAttribute("data-collapsed")}if(l.scrollWidth<=l.clientWidth){let w=m?[...d].sort((v,z)=>m(z)-m(v)):d,T=-1/0;for(let v of w){if(!v.hasAttribute("data-collapsed"))continue;let z=m?.(v)??0;z<T||(v.removeAttribute("data-collapsed"),!(l.scrollWidth<=l.clientWidth)&&(v.setAttribute("data-collapsed",""),m&&(T=z)))}}St(l,e.moreLabel)}let f=l=>l.querySelectorAll(".ribbon-panel");return{fitPanel:c,attach(l){if(typeof ResizeObserver>"u")return()=>{};let d=new ResizeObserver(v=>{for(let z of v)c(z.target)}),u=0,m=new MutationObserver(()=>{u||(u=requestAnimationFrame(()=>{u=0,p(),m.takeRecords()}))}),p=()=>{for(let v of f(l)){if(v.hidden||v.querySelector('[aria-expanded="true"].ribbon-overflow-button'))continue;let z=v.querySelector(":scope > .ribbon-scroll-more"),C=v.scrollWidth-(z?.offsetWidth??0)>v.clientWidth,q=v.querySelector(":scope > .ribbon-group:not([data-collapsed])");C&&q&&c(v)}},y=new WeakSet,w=()=>{for(let v of f(l))y.has(v)||(y.add(v),d.observe(v),m.observe(v,{childList:!0,subtree:!0}))};w();let T=new MutationObserver(w);return T.observe(l,{childList:!0}),()=>{T.disconnect(),d.disconnect(),m.disconnect(),u&&cancelAnimationFrame(u)}},refit(l){for(let d of f(l))c(d)},close:l=>{(!l||ue(i,l))&&t?.()}}}export{Vr as a,ve as b,Yt as c,aa as d,ct as e,ii as f,ri as g,xa as h,Za as i,es as j,zt as k,is as l,os as m,rs as n,as as o,ls as p,cs as q,bo as r,yo as s,fs as t,bs as u,gs as v,ms as w,xs as x,zs as y,As as z,Cs as A,Es as B,Ds as C,xt as D,Os as E,Ps as F,Ms as G,Rs as H,Is as I,_s as J,Us as K};
