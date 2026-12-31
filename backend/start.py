"""Start the Linux container after its persistent volume has been mounted."""

import os
import pwd
import subprocess
import sys


def main():
    if os.getenv("RAILWAY_SERVICE_ID") and os.getenv("RAILWAY_VOLUME_MOUNT_PATH") != "/data":
        sys.exit("Attach a persistent Railway volume at /data before starting.")

    # New Railway volumes are root-owned. Only change the mount point itself.
    if os.getuid() == 0:
        editor = pwd.getpwnam("editor")
        os.chown("/data", editor.pw_uid, editor.pw_gid)
        os.setgroups([])
        os.setgid(editor.pw_gid)
        os.setuid(editor.pw_uid)
        os.environ["HOME"] = editor.pw_dir
    os.umask(0o077)

    subprocess.run([sys.executable, "manage.py", "migrate", "--noinput"], check=True)
    os.execlp(
        "gunicorn", "gunicorn", "editor_project.wsgi:application",
        "--bind", f"0.0.0.0:{os.getenv('PORT', '8000')}",
        "--workers", "1", "--threads", "4", "--timeout", "180",
    )


if __name__ == "__main__":
    main()
