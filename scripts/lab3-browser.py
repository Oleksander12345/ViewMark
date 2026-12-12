import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

base = 'http://localhost:24283'
fixture = Path(sys.argv[1]).resolve(strict=True)
assert fixture.read_bytes()[:4] == b'glTF'
comment = 'Lab 3 guest pin ' + uuid4().hex[:8]
reply = 'Lab 3 reply to the same pin'


def assert_ok(response):
    assert response.ok, f'HTTP {response.status} for {urlsplit(response.url).path.split("/")[-1]}'
    return response


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(
        executable_path=os.environ['VIEWMARK_CHROME_PATH'],
        headless=True,
        args=['--enable-unsafe-swiftshader'],
    )
    owner = browser.new_context(viewport={'width': 1280, 'height': 940})
    guest = browser.new_context(viewport={'width': 1280, 'height': 940})
    responder = browser.new_context(viewport={'width': 1280, 'height': 940})
    for context in (guest, responder):
        assert not context.cookies()

    assert_ok(owner.request.post(base + '/api/auth/register', data={
        'email': uuid4().hex + '@example.invalid',
        'password': uuid4().hex + '-lab3',
    }))
    project = assert_ok(owner.request.post(base + '/api/projects', data={
        'name': 'Lab 3 browser fixture',
    })).json()
    page = owner.new_page()
    page.goto(base + '/dashboard/projects/' + project['id'], timeout=120000)
    with page.expect_response(
        lambda response: '/api/local-upload/' in response.url and response.request.method == 'PUT',
        timeout=90000,
    ) as uploaded:
        page.locator('input[type=file]').set_input_files(fixture)
    assert_ok(uploaded.value)
    expect(page.get_by_text('Ready', exact=True).first).to_be_visible(timeout=90000)
    expect(page.get_by_text(fixture.name, exact=True).first).to_be_visible()
    print('PASS browser upload and READY', flush=True)
    page.get_by_role('link', name='Share', exact=True).click()
    expect(page.get_by_role('checkbox', name='Allow comments')).to_be_checked()
    page.get_by_role('button', name='Create review link').click()
    share = page.get_by_role('textbox', name=re.compile('Review link ready'))
    expect(share).to_have_value(re.compile(r'^http://localhost:24283/viewer/'))
    share_url = share.input_value() + '?engine=babylon'

    def open_viewer(context):
        model = context.new_page()
        with model.expect_response(
            lambda response: '/api/share-links/' in response.url
            and urlsplit(response.url).path.endswith('/model.glb') and response.ok,
            timeout=90000,
        ):
            assert_ok(model.goto(share_url, wait_until='domcontentloaded', timeout=90000))
        expect(model.get_by_role('button', name='Add pin')).to_be_visible(timeout=60000)
        expect(model.locator('canvas')).to_be_visible()
        expect(model.get_by_text('Loading 3D scene', exact=True)).to_be_hidden()
        return model

    model = open_viewer(guest)
    print('PASS browser guest GLB asset and canvas', flush=True)
    canvas = model.locator('canvas')
    model.get_by_role('button', name='Add pin').click()
    bounds = canvas.bounding_box()
    editor = model.locator('textarea')
    for x, y in [(0.50, 0.50), (0.47, 0.54), (0.55, 0.56), (0.51, 0.47), (0.45, 0.46)]:
        canvas.click(position={'x': bounds['width'] * x, 'y': bounds['height'] * y})
        if editor.count():
            break
    expect(editor).to_be_visible()
    editor.fill(comment)
    with model.expect_response(
        lambda response: '/comments?' in response.url and response.request.method == 'POST',
    ) as posted:
        model.get_by_role('button', name='Post comment').click()
    saved = assert_ok(posted.value).json()
    assert saved['position'] and saved.get('normal')
    expect(model.get_by_title(comment, exact=True)).to_be_visible()
    print('PASS browser guest surface comment', flush=True)

    response_page = open_viewer(responder)
    response_page.get_by_title(comment, exact=True).click()
    response_page.get_by_placeholder('Write a reply…').fill(reply)
    with response_page.expect_response(
        lambda response: '/replies' in response.url and response.request.method == 'POST',
    ) as replied:
        response_page.get_by_role('button', name='Reply', exact=True).click()
    assert_ok(replied.value)
    expect(response_page.get_by_text(reply, exact=True)).to_be_visible()
    model.reload(wait_until='domcontentloaded')
    expect(model.get_by_title(comment, exact=True)).to_be_visible(timeout=60000)
    model.get_by_title(comment, exact=True).click()
    expect(model.get_by_text(reply, exact=True)).to_be_visible()
    print(json.dumps({
        'browser': browser.version,
        'fixture_bytes': fixture.stat().st_size,
        'checks': ['upload', 'ready', 'share', 'guest_glb', 'surface_pin',
                   'reply_from_separate_guest', 'comment_and_reply_after_reload'],
    }))
    browser.close()
