"""Reach the same TLS-verified provider when a regional DNS answer is unavailable."""
import asyncio
import logging
import os
from ipaddress import ip_address
import httpx

HOST = "api.open-meteo.com"
logger = logging.getLogger(__name__)


class OpenMeteo:
    def __init__(self, client: httpx.AsyncClient):
        self.client = client
        self.alternate = None
        self.lock = asyncio.Lock()

    async def get(self, path, params):
        if self.alternate is None:
            try:
                response = await self.client.get(f"https://{HOST}{path}", params=params)
                response.raise_for_status()
                return response.json()
            except httpx.HTTPStatusError as exc:
                logger.warning("Open-Meteo %s returned HTTP %s", path, exc.response.status_code)
                raise
            except (httpx.ConnectTimeout, httpx.ConnectError) as exc:
                if os.getenv("OPEN_METEO_DNS_RETRY","false").lower()!="true":
                    logger.warning("Open-Meteo %s connection failed (%s)", path, type(exc).__name__)
                    raise
                async with self.lock:
                    if self.alternate is None:
                        # Query only the provider hostname. No workout coordinates leave for DNS.
                        lookup = await self.client.get("https://dns.google/resolve",
                            params={"name": HOST, "type": "A"}, timeout=2)
                        lookup.raise_for_status()
                        answers = lookup.json().get("Answer", [])
                        self.alternate = next((a["data"] for a in answers if a.get("type")==1
                            and a.get("name","").rstrip(".")==HOST and ip_address(a["data"]).is_global), "")
                if not self.alternate:
                    raise exc
        if not self.alternate:
            raise httpx.ConnectError("Open-Meteo is unavailable")
        # SNI and certificate verification remain bound to the original provider hostname.
        response = await self.client.get(f"https://{self.alternate}{path}", params=params,
            headers={"Host":HOST}, extensions={"sni_hostname":HOST})
        response.raise_for_status()
        return response.json()
