// Plain TS types shared between API, worker and web.

export type Vec3 = { x: number; y: number; z: number };

export type CameraSnapshot = {
  position: Vec3;
  target: Vec3;
  // Optional: stored for future "jump to view" feature.
  fov?: number;
};

export type CommentAnchor = {
  meshName?: string | null;
  position: Vec3;
  normal?: Vec3 | null;
  camera?: CameraSnapshot | null;
};
