import React, { createContext, useContext, useState, useRef, useEffect, useCallback } from 'react';
import { useAuth } from './AuthContext';
import { useToast } from '../components/ui/Toast';
import { WebRTCManager } from '../utils/webrtc';
import { ReconnectingWebSocket } from '../utils/websocket';
import { sounds } from '../utils/sounds';
import api from '../utils/api';
import IncomingCallModal from '../components/calls/IncomingCallModal';
import ActiveCallScreen from '../components/calls/ActiveCallScreen';
import useNotificationsSocket from '../hooks/useNotificationsSocket';

export interface IncomingCallData {
  callId: string;
  roomId: string;
  callType: 'audio' | 'video';
  caller: {
    id: string;
    username: string;
    avatar_url?: string | null;
  };
  conversationId?: string;
}

export interface ActiveCallData {
  callId: string;
  roomId: string;
  callType: 'audio' | 'video';
  partner: {
    id?: string;
    username: string;
    avatar_url?: string | null;
  };
}

export interface StartCallOptions {
  recipientId?: string;
  conversationId?: string;
  callType: 'audio' | 'video';
  partner: {
    id: string;
    username: string;
    avatar_url?: string | null;
  };
}

interface CallContextType {
  incomingCall: IncomingCallData | null;
  activeCall: ActiveCallData | null;
  startCall: (options: StartCallOptions) => Promise<void>;
  acceptIncomingCall: () => Promise<void>;
  rejectIncomingCall: () => Promise<void>;
  endCall: () => Promise<void>;
  handleIncomingCall: (callData: any) => void;
}

const CallContext = createContext<CallContextType | undefined>(undefined);

export const CallProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const { showToast } = useToast();

  const [incomingCall, setIncomingCall] = useState<IncomingCallData | null>(null);
  const [activeCall, setActiveCall] = useState<ActiveCallData | null>(null);

  const callSocketRef = useRef<ReconnectingWebSocket | null>(null);
  const webrtcManagerRef = useRef<WebRTCManager | null>(null);

  const handleEndCallCleanup = useCallback(() => {
    if (callSocketRef.current) {
      try {
        callSocketRef.current.send({ type: 'call_end', payload: {} });
        callSocketRef.current.close();
      } catch (e) {}
      callSocketRef.current = null;
    }
    if (webrtcManagerRef.current) {
      try {
        webrtcManagerRef.current.hangup();
      } catch (e) {}
      webrtcManagerRef.current = null;
    }
    setActiveCall(null);
    setIncomingCall(null);
  }, []);

  const endCall = useCallback(async () => {
    if (activeCall) {
      try {
        await api.post(`/api/calls/${activeCall.callId}/action/`, {
          action: 'end',
          duration_seconds: 0,
        });
      } catch (e) {}
    }
    handleEndCallCleanup();
  }, [activeCall, handleEndCallCleanup]);

  const setupCallSignaling = async (callId: string, roomId: string, type: 'audio' | 'video', isCaller: boolean) => {
    if (callSocketRef.current) {
      callSocketRef.current.close();
      callSocketRef.current = null;
    }

    const token = localStorage.getItem('chatnova_access_token') || '';
    const signalingSocket = new ReconnectingWebSocket(`/ws/calls/${roomId}/`, token);
    callSocketRef.current = signalingSocket;

    const manager = new WebRTCManager({
      onIceCandidate: (candidate) => {
        signalingSocket.send({
          type: 'ice_candidate',
          payload: candidate,
        });
      },
      onConnectionStateChange: (state) => {
        if (state === 'failed' || state === 'disconnected') {
          handleEndCallCleanup();
        }
      },
    });
    webrtcManagerRef.current = manager;

    await manager.initConnection();
    try {
      await manager.startLocalStream(type === 'video');
    } catch (streamErr) {
      console.warn('Microphone/Camera permission required for calls', streamErr);
    }

    signalingSocket.on('offer', async (data: any) => {
      if (!isCaller && webrtcManagerRef.current) {
        try {
          const answer = await webrtcManagerRef.current.handleOffer(data.payload);
          signalingSocket.send({
            type: 'answer',
            payload: answer,
          });
        } catch (err) {
          console.error('Error handling WebRTC offer', err);
        }
      }
    });

    signalingSocket.on('answer', async (data: any) => {
      if (isCaller && webrtcManagerRef.current) {
        try {
          await webrtcManagerRef.current.handleAnswer(data.payload);
        } catch (err) {
          console.error('Error handling WebRTC answer', err);
        }
      }
    });

    signalingSocket.on('ice_candidate', async (data: any) => {
      if (webrtcManagerRef.current && data.payload) {
        try {
          await webrtcManagerRef.current.addIceCandidate(data.payload);
        } catch (err) {
          console.error('Error adding ICE candidate', err);
        }
      }
    });

    signalingSocket.on('call_reject', () => {
      handleEndCallCleanup();
      showToast('Call was declined.', 'info');
    });

    signalingSocket.on('call_end', () => {
      handleEndCallCleanup();
      showToast('Call ended.', 'info');
    });

    signalingSocket.on('peer_disconnected', () => {
      handleEndCallCleanup();
      showToast('Partner disconnected.', 'info');
    });

    signalingSocket.on('_open', async () => {
      if (isCaller) {
        try {
          const offer = await manager.createOffer();
          signalingSocket.send({
            type: 'offer',
            payload: offer,
          });
        } catch (e) {
          console.error('Error creating WebRTC offer', e);
        }
      }
    });

    signalingSocket.connect();
  };

  const startCall = async ({ recipientId, conversationId, callType, partner }: StartCallOptions) => {
    sounds.playSent();
    try {
      const res = await api.post('/api/calls/initiate/', {
        conversation_id: conversationId,
        recipient_id: recipientId,
        call_type: callType,
      });

      const callData = res.data;
      const roomId = callData.room_id;
      const callId = callData.id;

      setActiveCall({
        callId,
        roomId,
        callType,
        partner: {
          id: partner.id,
          username: partner.username,
          avatar_url: partner.avatar_url,
        },
      });

      await setupCallSignaling(callId, roomId, callType, true);
    } catch (err: any) {
      showToast(err.response?.data?.detail || 'Failed to initiate call.', 'error');
    }
  };

  const handleIncomingCall = useCallback((callData: any) => {
    if (!callData) return;
    const callerId = callData.caller?.id || callData.caller_id;
    if (callerId && user && String(callerId) === String(user.id)) {
      return;
    }

    setIncomingCall((prev) => {
      if (prev && prev.callId === (callData.call_id || callData.id)) {
        return prev;
      }
      return {
        callId: callData.call_id || callData.id,
        roomId: callData.room_id,
        callType: callData.call_type || 'audio',
        caller: callData.caller || {
          id: callerId,
          username: callData.caller_username || 'Caller',
          avatar_url: callData.caller_avatar,
        },
        conversationId: callData.conversation_id,
      };
    });
  }, [user]);

  const acceptIncomingCall = async () => {
    if (!incomingCall) return;
    try {
      await api.post(`/api/calls/${incomingCall.callId}/action/`, { action: 'accept' });
      const currentCall = incomingCall;
      setIncomingCall(null);
      setActiveCall({
        callId: currentCall.callId,
        roomId: currentCall.roomId,
        callType: currentCall.callType,
        partner: currentCall.caller,
      });
      await setupCallSignaling(currentCall.callId, currentCall.roomId, currentCall.callType, false);
    } catch (err) {
      showToast('Failed to accept call.', 'error');
      setIncomingCall(null);
    }
  };

  const rejectIncomingCall = async () => {
    if (!incomingCall) return;
    try {
      await api.post(`/api/calls/${incomingCall.callId}/action/`, { action: 'reject' });
    } catch (err) {}
    setIncomingCall(null);
  };

  // Connect global notification feed for real-time incoming calls
  useNotificationsSocket({
    userId: user?.id,
    onIncomingCall: (callData) => {
      handleIncomingCall(callData);
    },
    onCallStatus: (statusData) => {
      if (statusData.action === 'reject' || statusData.action === 'end' || statusData.status === 'ended' || statusData.status === 'rejected') {
        handleEndCallCleanup();
      }
    },
    onNotification: (notif: any) => {
      if (notif.type === 'incoming_call' || notif.action === 'incoming_call') {
        handleIncomingCall(notif);
      } else if (notif.type === 'call_status' || notif.action?.startsWith('call_')) {
        if (notif.status === 'ended' || notif.status === 'rejected' || notif.action === 'call_end' || notif.action === 'call_reject') {
          handleEndCallCleanup();
        }
      }
    },
  });

  useEffect(() => {
    return () => {
      if (callSocketRef.current) {
        callSocketRef.current.close();
      }
      if (webrtcManagerRef.current) {
        webrtcManagerRef.current.hangup();
      }
    };
  }, []);

  return (
    <CallContext.Provider
      value={{
        incomingCall,
        activeCall,
        startCall,
        acceptIncomingCall,
        rejectIncomingCall,
        endCall,
        handleIncomingCall,
      }}
    >
      {children}

      {/* Global Incoming Call Dialog */}
      {incomingCall && (
        <IncomingCallModal
          isOpen={true}
          caller={incomingCall.caller}
          callType={incomingCall.callType}
          onAccept={acceptIncomingCall}
          onReject={rejectIncomingCall}
        />
      )}

      {/* Global Active Call Fullscreen Overlay */}
      {activeCall && webrtcManagerRef.current && (
        <ActiveCallScreen
          callId={activeCall.callId}
          partner={activeCall.partner}
          callType={activeCall.callType}
          webrtcManager={webrtcManagerRef.current}
          onEndCall={endCall}
        />
      )}
    </CallContext.Provider>
  );
};

export const useCall = (): CallContextType => {
  const context = useContext(CallContext);
  if (!context) {
    throw new Error('useCall must be used within a CallProvider');
  }
  return context;
};

export default CallContext;
