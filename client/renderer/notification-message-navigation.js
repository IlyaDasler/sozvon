(() => {
  async function navigate(
    open,
    {
      state,
      selectContact,
      selectRoom,
      dmHistory,
      roomHistory,
      loadHistory,
      seekMessage,
      openThread,
      jumpToMessage,
      element
    }
  ) {
    const messageId = Number(open?.message);
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return false;

    if (open?.contact && state.contacts.has(open.contact)) {
      const wasHistoryLoaded = state.history?.has(open.contact);
      await selectContact(open.contact);
      if (state.selectedId !== open.contact) return true;
      if (wasHistoryLoaded && !state.history?.get(open.contact)?.length) await loadHistory(dmHistory(open.contact));
      if (state.selectedId === open.contact && state.history?.has(open.contact))
        await seekMessage(element('messages'), messageId);
      return true;
    }

    if (!open?.room || !state.rooms.has(open.room)) return false;
    const wasRoomHistoryLoaded = state.roomHistory.has(open.room);
    await selectRoom(open.room);
    if (state.selectedRoomId !== open.room) return true;

    if (open.thread && typeof openThread === 'function') {
      await openThread({ id: open.thread, threadRoot: open.thread }, { kind: 'room', roomId: open.room });
      jumpToMessage(element('thread-list'), messageId);
      return true;
    }

    if (wasRoomHistoryLoaded && !state.roomHistory.get(open.room)?.length) await loadHistory(roomHistory(open.room));
    if (state.selectedRoomId === open.room && state.roomHistory.has(open.room)) {
      await seekMessage(element('room-messages'), messageId);
    }
    return true;
  }

  const api = Object.freeze({ navigate });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.SozvonNotificationMessageNavigation = api;
})();
