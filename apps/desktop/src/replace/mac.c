/**
 * Puts the new version of the app in the place of the one that is quitting, on macOS (M19 §5):
 *
 *     replace <pid of the app> <the app> <the new one> <version of the new one> <up> <outcome>
 *
 * The two change places in one step, so there is an app at every moment, whatever happens to this
 * program. The old one stays where the new one was. The new one writes its version to `up` once it
 * is; if it ends before, they change back. When the old one stays, `outcome` says why, before that
 * opens: `failed` when the new one ran and ended, `kept` when it never ran. `build.mjs` compiles
 * this. It writes what it does to standard error.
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

/** Whether the file says that this version is up: another one may have written it. */
static int is_up(const char *path, const char *version) {
  char text[128] = "";
  FILE *file = fopen(path, "r");
  if (!file) return 0;
  size_t length = fread(text, 1, sizeof text - 1, file);
  fclose(file);
  text[length] = 0;
  return strcmp(text, version) == 0;
}

static int back(const char *app, const char *path, const char *outcome) {
  FILE *file = fopen(path, "w");
  if (file) {
    fputs(outcome, file);
    fclose(file);
  }
  start(app, 0);
  return 1;
}

int main(int count, char **args) {
  if (count != 7) return 2;
  pid_t old = atoi(args[1]);
  const char *app = args[2], *other = args[3], *version = args[4];
  const char *up = args[5], *outcome = args[6];

  while (kill(old, 0) == 0) usleep(MOMENT);
  if (swap(app, other) != 0) return back(app, outcome, "kept");
  pid_t opened = start(app, 1);
  while (!is_up(up, version)) {
    int status = 0;
    pid_t ended = opened < 0 ? opened : waitpid(opened, &status, WNOHANG);
    // However long it takes: only one that ended did not come up.
    if (ended != 0) {
      if (is_up(up, version)) break;
      int ran = ended > 0 && WIFEXITED(status) && WEXITSTATUS(status) == 0;
      fprintf(stderr, "replace: the new version %s, going back\n", ran ? "ended" : "was not opened");
      swap(app, other);
      return back(app, outcome, ran ? "failed" : "kept");
    }
    usleep(MOMENT);
  }
  if (opened > 0) kill(opened, SIGTERM); // `open` alone, not the app
  return 0;
}
