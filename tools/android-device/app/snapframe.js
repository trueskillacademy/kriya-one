// The live view's screenshot frames (b20, item 86 a): while the phone's video has no picture (a slow start, a lost
// key frame), the launchpad sends screenshots on the same stream as video-wire IMAGE messages (an encoded JPEG or
// PNG, server/phonesnap.ts). They are drawn as they come, until the video's first decoded frame; after that
// a late one is dropped (it would flash an older screen over the live video).
/**
 * A drawer for IMAGE payloads. ctx: the canvas 2D context; view(): {w, h, decoded, lastFrameAt}; setSize(w, h);
 * shown(): count a frame (fps, the overlay); note(text): the subtitle.
 */
export function imageFrames({ ctx, view, setSize, shown, note }) {
  let busy = false;
  let n = 0;
  return async function draw(payload) {
    if (busy || view().decoded) return; // one at a time; the video has a picture: not needed
    busy = true;
    try {
      const bmp = await createImageBitmap(new Blob([payload]));
      if (!view().decoded) {
        setSize(bmp.width, bmp.height);
        ctx.drawImage(bmp, 0, 0, view().w, view().h);
        if (!n++) note('snapshots while the video starts');
        shown();
      }
      bmp.close?.();
    } catch {}
    busy = false;
  };
}
