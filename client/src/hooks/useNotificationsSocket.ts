import { useEffect, useRef, useState, useCallback } from 'react';
import { ReconnectingWebSocket } from '../utils/websocket';
import { sounds } from '../utils/sounds';
import { Notification } from '../types';

interface UseNotificationsSocketOptions {
  userId?: string;
  onNotification?: (notification: Notification) => void;
  onIncomingCall?: (callData: { call_id: string; room_id: string; caller: any; call_type: string; conversation_id?: string }) => void;
  onCallStatus?: (statusData: { action?: string; status?: string; call_id?: string }) => void;
  onBadgeCount?: (count: number) => void;
}

export const useNotificationsSocket = ({
  userId,
  onNotification,
  onIncomingCall,
  onCallStatus,
  onBadgeCount,
}: UseNotificationsSocketOptions = {}) => {
  const [isConnected, setIsConnected] = useState(false);
  const socketRef = useRef<ReconnectingWebSocket | null>(null);

  const onNotificationRef = useRef(onNotification);
  onNotificationRef.current = onNotification;
  const onIncomingCallRef = useRef(onIncomingCall);
  onIncomingCallRef.current = onIncomingCall;
  const onCallStatusRef = useRef(onCallStatus);
  onCallStatusRef.current = onCallStatus;
  const onBadgeCountRef = useRef(onBadgeCount);
  onBadgeCountRef.current = onBadgeCount;

  useEffect(() => {
    const token = localStorage.getItem('chatnova_access_token');
    if (!token) return;

    const socket = new ReconnectingWebSocket('/ws/notifications/', token);
    socketRef.current = socket;

    socket.on('_open', () => {
      setIsConnected(true);
    });

    socket.on('_close', () => {
      setIsConnected(false);
    });

    socket.on('notification', (data: { notification: Notification }) => {
      sounds.playNotification();
      onNotificationRef.current?.(data.notification);
    });

    socket.on('incoming_call', (data: any) => {
      sounds.playRingtone();
      onIncomingCallRef.current?.(data);
    });

    socket.on('call_status', (data: any) => {
      onCallStatusRef.current?.(data);
    });

    socket.on('call_reject', (data: any) => {
      onCallStatusRef.current?.({ action: 'reject', ...data });
    });

    socket.on('call_end', (data: any) => {
      onCallStatusRef.current?.({ action: 'end', ...data });
    });

    socket.on('badge_count', (data: { count: number }) => {
      onBadgeCountRef.current?.(data.count);
    });

    socket.connect();

    return () => {
      socket.close();
      socketRef.current = null;
    };
  }, [userId]);

  const markAllRead = useCallback(() => {
    socketRef.current?.send({ type: 'mark_all_read' });
  }, []);

  return {
    isConnected,
    markAllRead,
  };
};

export default useNotificationsSocket;
