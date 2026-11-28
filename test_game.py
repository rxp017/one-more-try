import subprocess, sys, time, json
from playwright.sync_api import sync_playwright

PORT = 8917
srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1"],
                       cwd="/downloads/one-more-try", stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.2)
console_msgs = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        page = b.new_page(viewport={"width": 1280, "height": 800})
        page.on("console", lambda m: console_msgs.append(f"{m.type}: {m.text[:200]}"))
        page.on("pageerror", lambda e: console_msgs.append(f"PAGEERROR: {e}"))
        page.goto(f"http://127.0.0.1:{PORT}/?auto=1&die_after=12")
        page.wait_for_timeout(3500)
        page.screenshot(path="/tmp/omt_1_start.png")
        # let autopilot play
        page.wait_for_timeout(12000)
        page.screenshot(path="/tmp/omt_2_mid.png")
        state = page.evaluate("document.getElementById('score').textContent")
        print("score mid:", state)
        # wait for death (die_after=12)
        page.wait_for_timeout(15000)
        page.screenshot(path="/tmp/omt_3_over.png")
        over_visible = page.evaluate("document.getElementById('gameover').classList.contains('show')")
        headline = page.evaluate("document.getElementById('goHeadline').textContent")
        print("gameover visible:", over_visible, "| headline:", headline)
        # click play again
        page.click("#playAgain")
        page.wait_for_timeout(1500)
        score2 = page.evaluate("document.getElementById('score').textContent")
        print("after play again, score:", score2)
        page.screenshot(path="/tmp/omt_4_restarted.png")
        b.close()
finally:
    srv.terminate()

print("--- console ---")
for m in console_msgs[:40]:
    print(m)
