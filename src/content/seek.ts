export function seekVideo(seconds: number) {
  const video = document.querySelector('video');
  if (video) {
    (video as HTMLVideoElement).currentTime = seconds;
  }
}
