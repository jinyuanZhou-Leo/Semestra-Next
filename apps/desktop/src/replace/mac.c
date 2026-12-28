/**
 * Puts the new version of the app in the place of the one that is quitting, on macOS (M19 §5):
 *
 *     replace <pid of the app> <the app> <the new one> <file the new one writes once it is up>
 *
 * The two change places in one step, so there is an app at every moment, whatever happens to this
 * program. The old one stays where the new one was; if the new one ends before it is up, they
 * change back. `build.mjs` compiles it. It writes what it does to standard error.
 */
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

static const useconds_t MOMENT = 100 * 1000;

static int swap(const char *app, const char *other) {
  if (renamex_np(app, other, RENAME_SWAP) == 0) return 0;
  fprintf(stderr, "replace: %s\n", strerror(errno));
  return -1;
}

/** Opens the app as the Finder does. With `wait`, the process lasts as long as the app. */
static pid_t start(const char *app, int wait) {
  pid_t child = fork();
  if (child != 0) return child;
  if (wait) execl("/usr/bin/open", "open", "-W", app, (char *)NULL);
  else execl("/usr/bin/open", "open", app, (char *)NULL);
  _exit(127);
}

int main(int count, char **args) {
  if (count != 5) return 2;
  pid_t old = atoi(args[1]);
  const char *app = args[2], *other = args[3], *up = args[4];

  while (kill(old, 0) == 0) usleep(MOMENT);
  if (swap(app, other) != 0) {
    start(app, 0);
    return 1;
  }
  pid_t opened = start(app, 1);
  while (access(up, F_OK) != 0) {
    // However long it takes: only one that ended did not come up.
    if (opened < 0 || waitpid(opened, NULL, WNOHANG) != 0) {
      if (access(up, F_OK) == 0) break;
      fprintf(stderr, "replace: the new version ended, going back\n");
      swap(app, other);
      start(app, 0);
      return 1;
    }
    usleep(MOMENT);
  }
  if (opened > 0) kill(opened, SIGTERM); // `open` alone, not the app
  return 0;
}
