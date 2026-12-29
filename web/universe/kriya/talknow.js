// The talking of this page (talk.js), if it has begun: for a text box that borrows its microphone (newapp/speak.js) and must
// not load all of it for that.
let one = null;
export const talkNow = () => one;
export const talkIs = (t) => (one = t);
