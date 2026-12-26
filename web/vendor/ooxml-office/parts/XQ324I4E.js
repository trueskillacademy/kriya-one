import{e as r}from"./CI53Y46J.js";import{h as a,l as n}from"./LQT7J3TJ.js";import{g as i}from"./2BM6P2OY.js";import{b as t}from"./5C7XULRA.js";var c=`:host {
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
`,s=class extends n{static requestEvent="office-message-bar-request";static testIdPrefix="office-message-bar";static styles=a(c);model={kind:"info",title:"",message:""};get state(){return this.model}set state(e){this.model=e,this.requestUpdate("state")}send(e){this.fire(this.constructor.requestEvent,e)}willUpdate(){let{testIdPrefix:e}=this.constructor;this.setAttribute("data-testid",`${e}-bar`),this.setAttribute("data-kind",this.model.kind)}render(){let{testIdPrefix:e}=this.constructor,o=this.model;return t`
			<div class="bar" role="status" part="bar">
				${r(o.kind==="info"?"help":"shield","icon")}
				<p class="text"
					>${o.title?t`<strong>${o.title}</strong>`:""}<span>${o.message}</span></p
				><slot></slot>
				${o.actionLabel?t`<button
								type="button"
								class="action"
								data-testid="${e}-action"
								@click=${()=>this.send({id:"action"})}
								>${o.actionLabel}</button
							>`:""}
				<button
					type="button"
					class="close"
					data-testid="${e}-close"
					aria-label=${o.closeLabel??"Close"}
					title=${o.closeLabel??"Close"}
					@click=${()=>this.send({id:"close"})}
					>${r("close","close-icon")}</button
				>
			</div>
		`}},u=i("office-ui-message-bar",()=>s);export{u as a};
