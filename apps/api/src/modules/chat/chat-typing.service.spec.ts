import { ConfigService } from '@nestjs/config';
import { ChatTypingService } from './chat-typing.service';

jest.mock('@nestjs/config', () => ({
  ConfigService: class {
    get() {
      return 8;
    }
  },
}));

describe('ChatTypingService', () => {
  it('expires typing after the last active socket lease, including refreshed leases', () => {
    jest.useFakeTimers();
    const typing = new ChatTypingService(
      new ConfigService({ CHAT_TYPING_TTL_SECONDS: 8 }),
    );
    const publish = jest.fn();
    try {
      typing.start('socket-1', 'conversation', 'user', publish);
      jest.advanceTimersByTime(4000);
      typing.start('socket-1', 'conversation', 'user', publish);
      typing.start('socket-2', 'conversation', 'user', publish);
      typing.disconnect('socket-2', publish);
      jest.advanceTimersByTime(7999);
      expect(publish.mock.calls).toEqual([['conversation', 'user', true]]);
      jest.advanceTimersByTime(1);
      expect(publish.mock.calls).toEqual([
        ['conversation', 'user', true],
        ['conversation', 'user', false],
      ]);
    } finally {
      typing.onModuleDestroy();
      jest.useRealTimers();
    }
  });
});
