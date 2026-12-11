import { Photo, photoState, signatureKey } from "../types";

type Checked = Photo & { cropChecked?: string };

export const needsCropCheck = (photo: Checked) => !!photo.cropReview && photoState(photo) === "ready" && photo.cropChecked !== signatureKey(photo.settings);

export const markCropChecked = (photo: Photo): Partial<Checked> => ({ cropChecked: signatureKey(photo.settings) });
