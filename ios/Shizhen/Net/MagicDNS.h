#include <arpa/inet.h>
#include <netdb.h>
#include <resolv.h>
#include <strings.h>

// Prefer the system resolver. A proxy on the simulator host may supply a synthetic IP.
// In that case ask Tailscale for the same name, without changing system DNS settings.
static inline int desktopRoute(const char *name, char *address) {
  struct addrinfo hints = {0}, *list = NULL;
  hints.ai_family = AF_INET;
  if (getaddrinfo(name, NULL, &hints, &list) == 0) {
    int valid = 0;
    for (struct addrinfo *row = list; row; row = row->ai_next) {
      uint32_t ip = ntohl(((struct sockaddr_in *)row->ai_addr)->sin_addr.s_addr);
      if ((ip >> 22) == (0x64400000 >> 22)) valid = 1;
    }
    freeaddrinfo(list);
    if (valid) return 0;
  }

  struct __res_state state = {0};
  if (res_ninit(&state) != 0) return -1;
  union res_sockaddr_union server = {0};
  server.sin.sin_family = AF_INET;
  server.sin.sin_len = sizeof(struct sockaddr_in);
  server.sin.sin_port = htons(53);
  inet_pton(AF_INET, "100.100.100.100", &server.sin.sin_addr);
  res_setservers(&state, &server, 1);
  state.retrans = 2;
  state.retry = 1;
  unsigned char packet[4096];
  int size = res_nquery(&state, name, ns_c_in, ns_t_a, packet, sizeof(packet));
  res_ndestroy(&state);
  ns_msg message;
  if (size <= 0 || size > sizeof(packet) || ns_initparse(packet, size, &message)) return -1;
  for (int i = 0; i < ns_msg_count(message, ns_s_an); i++) {
    ns_rr rr;
    if (ns_parserr(&message, ns_s_an, i, &rr)) return -1;
    if (ns_rr_type(rr) == ns_t_a && ns_rr_rdlen(rr) == 4 && !strcasecmp(ns_rr_name(rr), name)
        && inet_ntop(AF_INET, ns_rr_rdata(rr), address, INET_ADDRSTRLEN)) return 1;
  }
  return -1;
}
