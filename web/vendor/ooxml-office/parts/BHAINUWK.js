import{h as i,l as o}from"./LQT7J3TJ.js";import{g as e}from"./2BM6P2OY.js";import{b as t}from"./5C7XULRA.js";var r=`:host {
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
`,n=class extends o{static styles=i(r);render(){return t`<slot></slot>`}},f=e("office-ui-ribbon-stack",()=>n);export{f as a};
