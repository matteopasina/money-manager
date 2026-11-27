from datetime import datetime, timedelta, timezone
from unittest.mock import Mock
import io
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET

import httpx
import pytest

from backend import database as db
from backend.errors import IntegrationError
from backend.integrations import ib_flex
from backend.integrations.base import run_steps


@pytest.fixture
def no_sleep(monkeypatch):
    monkeypatch.setattr(time, 'sleep', lambda _: None)


def _bank(provider):
    return db.container().banks[provider]


@pytest.mark.parametrize('provider', ['bbva', 'revolut'])
def test_transaction_sync_uses_inclusive_90_days_and_all_pages(tmp_db, monkeypatch, provider):
    account = db.add_account('Test bank', 'EUR', 'liquid')
    db.set_setting(f'{provider}_eb_account_uid', 'test-uid')
    calls = []

    def get_page(path, params):
        calls.append(params)
        row = {
            'booking_date': datetime.now(timezone.utc).date().isoformat(),
            'transaction_amount': {'amount': '12', 'currency': account.currency},
            'credit_debit_indicator': 'DBIT',
            'remittance_information': ['First' if 'continuation_key' not in params else 'Second'],
        }
        return {'transactions': [row], 'continuation_key': 'page-2' if 'continuation_key' not in params else None}

    bank = _bank(provider)
    monkeypatch.setattr(bank.client, 'get', get_page)
    assert bank.sync_transactions(account.id, days=90)['inserted'] == 2
    assert calls[0]['date_from'] == (datetime.now(timezone.utc).date() - timedelta(days=89)).isoformat()
    assert calls[0]['date_to'] == datetime.now(timezone.utc).date().isoformat()
    assert calls[1] == {**calls[0], 'continuation_key': 'page-2'}
    assert bank.sync_transactions(account.id, days=90)['inserted'] == 0


def test_bbva_import_floor_still_prevents_duplicate_historical_imports(tmp_db, monkeypatch):
    account = db.add_account('Test bank', 'EUR', 'liquid')
    today = datetime.now(timezone.utc).date().isoformat()
    db.set_setting('bbva_eb_account_uid', 'test-uid')
    db.set_setting('bbva_eb_tx_date_from', today)
    get_page = Mock(return_value={'transactions': []})
    bank = _bank('bbva')
    monkeypatch.setattr(bank.client, 'get', get_page)
    bank.sync_transactions(account.id, days=90)
    assert get_page.call_args.args[1]['date_from'] == today


def test_repeated_continuation_key_fails_instead_of_looping(tmp_db, monkeypatch):
    client = _bank('bbva').client
    get_page = Mock(return_value={'transactions': [], 'continuation_key': 'same-page'})
    monkeypatch.setattr(client, 'get', get_page)
    with pytest.raises(IntegrationError) as error:
        client.transactions('uid', '2026-01-01', '2026-01-02')
    assert error.value.status_code == 502
    assert get_page.call_count == 2


@pytest.mark.parametrize('provider', ['bbva', 'revolut'])
def test_later_page_failure_does_not_import_partial_transactions(tmp_db, monkeypatch, provider):
    account = db.add_account('Test bank', 'EUR', 'liquid')
    db.set_setting(f'{provider}_eb_account_uid', 'test-uid')
    bank = _bank(provider)
    get_page = Mock(side_effect=[{'transactions': [{}], 'continuation_key': 'next'}, IntegrationError(503, 'offline')])
    insert = Mock()
    monkeypatch.setattr(bank.client, 'get', get_page)
    monkeypatch.setattr(db.container().transactions, 'insert', insert)
    with pytest.raises(IntegrationError):
        bank.sync_transactions(account.id, days=90)
    insert.assert_not_called()


@pytest.mark.parametrize('provider', ['bbva', 'revolut'])
def test_status_distinguishes_expired_consent_from_service_errors(tmp_db, monkeypatch, provider):
    from backend.integrations.enable_banking import _error
    db.set_setting(f'{provider}_eb_session_id', 'session')
    bank = _bank(provider)
    for code, expected in [('EXPIRED_SESSION', 'expired'), ('CLOSED_SESSION', 'expired'),
                           ('SESSION_DOES_NOT_EXIST', 'expired'), ('ASPSP_TIMEOUT', 'unknown'),
                           ('UNAUTHORIZED_ACCESS', 'unknown')]:
        error = _error(httpx.Response(422, json={'error': code, 'message': code}))
        monkeypatch.setattr(bank.client, 'get', Mock(side_effect=error))
        assert bank.link_status()['status'] == expected
    monkeypatch.setattr(bank.client, 'get', Mock(return_value={
        'status': 'AUTHORIZED', 'accounts': ['uid'], 'access': {'valid_until': '2026-12-01T00:00:00Z'},
    }))
    active = bank.link_status()
    assert active['status'] == 'active'
    assert active['valid_until'] == '2026-12-01T00:00:00Z'


def test_bank_balance_still_updates_after_transactions_failure():
    balances = Mock(return_value={'inserted': 1})
    with pytest.raises(IntegrationError) as error:
        run_steps([('Transactions', Mock(side_effect=IntegrationError(502, 'period invalid'))), ('Balance', balances)])
    balances.assert_called_once_with()
    assert 'Balance: 1 imported' in str(error.value)
    assert 'period invalid' in str(error.value)


def test_get_retries_temporary_errors_but_not_expired_sessions(tmp_db, monkeypatch, no_sleep):
    client = _bank('bbva').client
    monkeypatch.setattr(client, 'headers', lambda: {})
    get = Mock(side_effect=[httpx.ConnectError('offline'), httpx.Response(503), httpx.Response(200, json={'ok': True})])
    monkeypatch.setattr(httpx, 'get', get)
    assert client.get('/aspsps') == {'ok': True}
    assert get.call_count == 3
    get = Mock(return_value=httpx.Response(422, json={'error': 'EXPIRED_SESSION'}))
    monkeypatch.setattr(httpx, 'get', get)
    with pytest.raises(IntegrationError) as error:
        client.get('/sessions/test')
    assert error.value.code == 'EXPIRED_SESSION'
    assert get.call_count == 1


def test_single_use_code_exchange_is_never_retried(tmp_db, monkeypatch):
    client = _bank('bbva').client
    monkeypatch.setattr(client, 'headers', lambda: {})
    post = Mock(side_effect=httpx.ReadTimeout('timeout'))
    monkeypatch.setattr(httpx, 'post', post)
    with pytest.raises(IntegrationError) as error:
        client.post('/sessions', {'code': 'single-use'})
    assert error.value.status_code == 503
    post.assert_called_once()


def _ib():
    return db.container().ib


def test_ib_retries_report_generation_errors_but_not_expired_tokens(tmp_db, monkeypatch, no_sleep):
    fetch = Mock(side_effect=[IntegrationError(503, 'temporary'), '<FlexQueryResponse/>'])
    monkeypatch.setattr(_ib(), '_fetch_once', fetch)
    assert _ib().fetch_statement('token', 'query') == '<FlexQueryResponse/>'
    assert fetch.call_count == 2
    fetch = Mock(side_effect=IntegrationError(400, 'expired'))
    monkeypatch.setattr(_ib(), '_fetch_once', fetch)
    with pytest.raises(IntegrationError):
        _ib().fetch_statement('token', 'query')
    fetch.assert_called_once()


@pytest.mark.parametrize('code,expected', [('1001', 503), ('1009', 503), ('1012', 400), ('1015', 400)])
def test_ib_error_classification(code, expected):
    with pytest.raises(IntegrationError) as error:
        ib_flex.raise_flex_error(ET.fromstring(f'<Response><ErrorCode>{code}</ErrorCode></Response>'))
    assert error.value.status_code == expected
    if code in {'1012', '1015'}:
        assert 'Replace the Flex Web Service token' in str(error.value)


def _url(call):
    req = call.args[0]
    return req if isinstance(req, str) else req.full_url


def test_ib_uses_documented_endpoints_and_accepts_lowercase_url(tmp_db, monkeypatch, no_sleep):
    open_url = Mock(side_effect=[
        io.BytesIO(b'<Response><Status>Success</Status><ReferenceCode>ref</ReferenceCode>'
                   b'<url>https://ndcdyn.interactivebrokers.com/Universal/servlet/FlexStatementService.GetStatement</url></Response>'),
        io.BytesIO(b'<FlexQueryResponse/>'),
    ])
    monkeypatch.setattr(urllib.request, 'urlopen', open_url)
    assert _ib()._fetch_once('test-token', 'test-query') == '<FlexQueryResponse/>'
    assert '/AccountManagement/FlexWebService/SendRequest?' in _url(open_url.call_args_list[0])
    assert '/AccountManagement/FlexWebService/GetStatement?' in _url(open_url.call_args_list[1])


def test_ib_read_timeout_retries_same_poll_reference(tmp_db, monkeypatch, no_sleep):
    send = io.BytesIO(b'<Response><Status>Success</Status><ReferenceCode>ref</ReferenceCode>'
                      b'<Url>https://example.test/GetStatement</Url></Response>')

    class SlowRead(io.BytesIO):
        def read(self):
            raise TimeoutError('The read operation timed out')

    open_url = Mock(side_effect=[send, SlowRead(), io.BytesIO(b'<FlexQueryResponse/>')])
    monkeypatch.setattr(urllib.request, 'urlopen', open_url)
    assert _ib().fetch_statement('synthetic-token', 'query') == '<FlexQueryResponse/>'
    assert open_url.call_count == 3
    assert _url(open_url.call_args_list[1]) == _url(open_url.call_args_list[2])


@pytest.mark.parametrize('failure', [
    TimeoutError('timeout'),
    urllib.error.URLError('https://example.test/?t=synthetic-token'),
    urllib.error.HTTPError('https://example.test', 503, 'Unavailable', {}, None),
])
def test_ib_transport_retries_are_bounded_and_redacted(tmp_db, monkeypatch, no_sleep, failure):
    open_url = Mock(side_effect=failure)
    monkeypatch.setattr(urllib.request, 'urlopen', open_url)
    with pytest.raises(IntegrationError) as error:
        _ib().fetch_statement('synthetic-token', 'query')
    assert open_url.call_count == 3
    assert error.value.status_code == 502
    assert 'synthetic-token' not in str(error.value)


def test_ib_permanent_http_error_is_not_retried(tmp_db, monkeypatch):
    open_url = Mock(side_effect=urllib.error.HTTPError('https://example.test', 403, 'Forbidden', {}, None))
    monkeypatch.setattr(urllib.request, 'urlopen', open_url)
    with pytest.raises(IntegrationError):
        _ib().fetch_statement('synthetic-token', 'query')
    open_url.assert_called_once()


def test_ib_nav_still_updates_after_transactions_failure(tmp_db, monkeypatch):
    db.set_setting('ib_account_id', '1')
    monkeypatch.setattr(_ib(), 'sync_transactions', Mock(side_effect=IntegrationError(502, 'temporary timeout')))
    nav = Mock(return_value={'inserted': 1})
    monkeypatch.setattr(_ib(), 'sync_nav', nav)
    with pytest.raises(IntegrationError) as error:
        _ib().sync()
    nav.assert_called_once_with(1)
    assert 'NAV: 1 imported.' in str(error.value)
    assert 'Transactions: temporary timeout' in str(error.value)
