import { POSE_SIZE } from "./chekiModel";
import { runChekiModel } from "./chekiRuntime";

const SIZE = 224;
const blank = (size: number) => runChekiModel(size === SIZE ? "type" : "pose", new Uint16Array(size * size * 3), [1, 3, size, size]);

let pose: Promise<unknown> | undefined;
let type: Promise<unknown> | undefined;

export const warmPose = () => pose ??= blank(POSE_SIZE).catch((error) => {
  pose = undefined;
  throw error;
});

export const warmType = () => type ??= blank(SIZE).catch((error) => {
  type = undefined;
  throw error;
});
