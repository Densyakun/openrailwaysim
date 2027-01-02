import { proxy } from 'valtio';

export const aerialPhotoState = proxy<{
  visible: boolean;
}>({
  visible: false,
});
