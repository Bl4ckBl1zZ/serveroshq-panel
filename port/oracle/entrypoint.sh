#!/bin/sh
# run.sh starts the container as the host's uid so files in the repo stay
# yours. ssh-keygen (backup receiver keys) refuses to run for a uid with no
# passwd entry, so add one.
if ! getent passwd "$(id -u)" >/dev/null 2>&1; then
    echo "oracle:x:$(id -u):$(id -g):oracle:/tmp:/bin/sh" >> /etc/passwd
fi
exec "$@"
