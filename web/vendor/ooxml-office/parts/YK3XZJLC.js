import{c as e}from"./OHA4GKEA.js";import"./7RGBMJLA.js";import"./GTXINLME.js";var o=`.dve-canvas[data-document-view='web'] {
	padding: 0;
}
/* The canvas has no padding here to lift the ruler into. */
.dve-canvas[data-document-view='web'] > .dve-ruler {
	top: 0;
	margin-block: 0;
}
[data-document-view='web'] > .dve-paper {
	width: calc(100% / var(--dve-zoom, 1)) !important;
	min-height: calc(100% / var(--dve-zoom, 1)) !important;
	padding: 1.5rem clamp(1rem, 4vw, 3rem) !important;
	column-count: auto !important;
	box-shadow: none;
	overflow-wrap: anywhere;
}
[data-document-view='web'] .dve-break-marker,
[data-document-view='web'] .dve-section-end::after,
[data-document-view='web'] > .dve-header-footer-slot {
	display: none !important;
}
`;function d(t){let a=e(t,o);return{dispose:()=>a.remove()}}export{d as mountView};
