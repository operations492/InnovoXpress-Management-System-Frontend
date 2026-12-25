import { useEffect } from 'react';
import { startPinBacklog } from './pinBacklog';

/** Goes on finding pins for imported orders on every page, for as long as somebody is signed in. Renders nothing. */
export function PinBacklogRunner() {
  useEffect(() => startPinBacklog(), []);
  return null;
}
