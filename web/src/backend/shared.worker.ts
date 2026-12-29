import { serve } from './host.ts';

// Every open tab talks to this one worker, so two windows really do share one desk.
(self as unknown as { onconnect: (e: MessageEvent) => void }).onconnect = (e) => serve(e.ports[0] as never, true);
