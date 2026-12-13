import { POSE_SIZE } from "./chekiModel";
import { runChekiModel } from "./chekiRuntime";

const SIZE = 224;
const blank = (model: "pose" | "bromide" | "type", size: number) => runChekiModel(model, new Uint16Array(size * size * 3), [1, 3, size, size]);

function once(run: () => Promise<unknown>) {
  let done: Promise<unknown> | undefined;
  return () => done ??= run().catch((error) => {
    done = undefined;
    throw error;
  });
}

export const warmPose = once(() => blank("pose", POSE_SIZE));
export const warmType = once(() => blank("type", SIZE));
export const warmBromide = once(() => blank("bromide", POSE_SIZE));
