from __future__ import annotations

from typing import Any, Protocol


class CallTransport(Protocol):
    """Abstraction separating browser simulated WebSocket transport from future PSTN telephony."""

    transport_type: str

    async def send_event(self, event_type: str, payload: dict[str, Any]) -> None: ...
    async def close(self) -> None: ...


class BrowserWebSocketTransport:
    transport_type = "browser_websocket_simulation"

    def __init__(self, websocket):
        self._ws = websocket

    async def send_event(self, event_type: str, payload: dict[str, Any]) -> None:
        await self._ws.send_json({"event": event_type, **payload})

    async def close(self) -> None:
        try:
            await self._ws.close()
        except Exception:
            pass


class TelephonyTransportStub:
    """
    Extension point for consented real telephony providers (e.g. Twilio / Exotel Media Streams).
    Not active in the browser-based simulation.
    """

    transport_type = "telephony_stub"

    async def send_event(self, _event_type: str, _payload: dict[str, Any]) -> None:
        raise NotImplementedError("Live PSTN telephony requires explicit provider setup and verified consent.")

    async def close(self) -> None:
        return None
