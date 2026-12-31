import { labelsToSvg } from './trace';
import type { LabelMap } from './trace';

addEventListener('message', (e: MessageEvent<{ map: LabelMap; width: number; height: number }>) => {
  postMessage(labelsToSvg(e.data.map, e.data.width, e.data.height));
});
