import { parseMusicScore } from "./musicScore";

self.onmessage = ({ data }: MessageEvent<string>) => self.postMessage(parseMusicScore(data));
