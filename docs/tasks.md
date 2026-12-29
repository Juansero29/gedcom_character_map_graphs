And finally this one: Sync status indicator (§8 Global toolbar)	public/index.html	Green/yellow/red indicator. Currently only a red dirty dot. Could add conflict (red) state.

Task 1:
There seems to be some very laggy behavior caused by some o(n) or o(n2) procedures probably, when clicking on a node to show it's immediate neighbors only. The lag is accompanied by a bug, only the immediate neighbor nodes are highlighted, however other relationships not tied to the clicked node directly are also highlighted which is not okay. There's also a similar bug when hovering over a node.

The rule is: when hovering or clicking, we highlight only the immediate nodes and relationships that come out from that node, nothing else.

When clicking on the node, we keep the moving behavior that focuses on that node, but we avoid too expensive CPU heavy processes to avoid label overlapping. We take the easy route, reducing the label text size, or moving awayt the nodes from each other progressively until the labels find a comfortable possition.

Task 2:
Still nothing happening when clicking on that specific relationship, on some other relationships it does work (although it doesn't load up the data of the relationship in the fields) but on that relationship it does not...

I just tried again deleting a relationship trough the edit button, and the edit button is doing nothing. This commit on the koreader plugin tried fixing the deleiton of relationships like these ones betwen siblings that come from a buggy state. Try to inspire yourself from that commit on the xray.koplugin repo to implement a fix so that the edit button does work:

634f6badf94370372cc65ce9f590a8e432991c94