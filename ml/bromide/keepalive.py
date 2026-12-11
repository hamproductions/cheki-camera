import os
import time

end = time.time() + 210
while time.time() < end and not any(os.path.exists(f"/content/bromide/out/{name}") for name in ("DONE", "FAILED")):
    print("alive", flush=True)
    time.sleep(15)
