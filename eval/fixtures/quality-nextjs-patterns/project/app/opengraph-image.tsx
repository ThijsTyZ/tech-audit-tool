import { ImageResponse } from 'next/og';

export default function OpengraphImage() {
  return new ImageResponse(<img src="https://example.com/logo.png" alt="" />);
}
