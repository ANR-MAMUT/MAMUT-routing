# Authors, Supervision, and Contributors

This page records the authorship, scientific supervision, project context, and contributor policy for MAMUT-routing. The citation order is Adrien Pichon, Florian Rascoussier, Romain Billot, Lina Fahed, Alexandru-Liviu Olteanu, Marc Sevaux and Christine Solnon. Machine-readable metadata is maintained in [CITATION.cff](https://github.com/ANR-MAMUT/MAMUT-routing/blob/main/CITATION.cff).

## Lead authors and maintainers

The original lead authors and maintainers of MAMUT-routing are listed in alphabetical order of last name:

- **Adrien Pichon**, aka Anzury: [GitHub](https://github.com/Anzury), [ORCID](https://orcid.org/0009-0005-8630-3962), [LinkedIn](https://www.linkedin.com/in/adrien-p-9332a4217/)
- **Florian Rascoussier**, aka [Onyr](https://onyr.net): [GitHub](https://github.com/0nyr), [ORCID](https://orcid.org/0009-0005-3253-9814), [LinkedIn](https://www.linkedin.com/in/florian-rascoussier-onyr/)

Both authors contributed equally to all aspects of the project which is a collaborative effort bringing together curated benchmark data, tooling, conventions, workbench, and website development.

## Scientific Supervision

MAMUT-routing is a collaboration between the original authors and is developed as part of [Adrien Pichon's](https://theses.fr/s395859) and [Florian Rascoussier's](https://theses.fr/s386454) PhD work.

The following coauthors provide scientific supervision and follow the 2 lead authors in citation order, alphabetically by last name:

- [**Romain Billot**](https://www.imt-atlantique.fr/en/person/romain-billot) ([ORCID](https://orcid.org/0000-0002-2614-3822))
- [**Lina Fahed**](https://www.imt-atlantique.fr/en/person/lina-fahed) ([ORCID](https://orcid.org/0000-0002-7207-0580))
- [**Alexandru-Liviu Olteanu**](http://www-labsticc.univ-ubs.fr/~olteanu/) ([ORCID](https://orcid.org/0000-0002-0715-2168))
- [**Marc Sevaux**](http://www-labsticc.univ-ubs.fr/~sevaux/) ([ORCID](https://orcid.org/0000-0003-3855-9072))
- [**Christine Solnon**](http://perso.citi.insa-lyon.fr/csolnon/) ([ORCID](https://orcid.org/0000-0002-0919-496X))

## Other acknowledgments

Special thanks to [Eduardo Queiroga](https://github.com/EduardoQueiroga), a maintainer of [CVRPlib](https://galgos.inf.puc-rio.br/cvrplib/en/about) who provided BKS files and to [Romain Fontaine](https://github.com/romainfontaine) for his help with [Grid5000](https://www.grid5000.fr/).

Additionally, the authors thank [Geoffrey De Smet](https://github.com/ge0ffrey) ([Timefold](https://timefold.ai/) CTO) for his valuable feedback on the [Reddit r/optimization post announcing the project](https://www.reddit.com/r/optimization/comments/1tpziek/announcing_mamutrouting_an_open_benchmark_catalog/) and to [Leon Lan](https://github.com/leonlan) ([PyVRP](https://github.com/PyVRP/PyVRP)) for his helpful feedback on the [PyVRP community post announcing the project](https://github.com/PyVRP/PyVRP/discussions/1109).

## Funding and Project Context

This work is part of the ANR-MAMUT project, [ANR-22-CE22-0016](https://anr.fr/Projet-ANR-22-CE22-0016).

## Additional Contributors

Contributions are welcome through pull requests or discussions on the [MAMUT-routing repository](https://github.com/ANR-MAMUT/MAMUT-routing).

New contributors are listed below in alphabetical order of last name, with their GitHub username and ORCID identifier when available, as well as their list of contributions to the project.

- **Farah Abdallah** ([GitHub](https://github.com/Farah-Omar-Abdallah)) - Improved Rifki-10 (60 customers) Duration BKS ([verification record](https://github.com/ANR-MAMUT/MAMUT-routing-Rifki2020/blob/main/contributions/2026-11-04-issue-2.json)) and Rifki-11 (60 customers) Duration BKS in [MAMUT-routing-TDVRPTW-Rifki2020 #3](https://github.com/ANR-MAMUT/MAMUT-routing-TDVRPTW-Rifki2020/pull/3). Improved Rifki-10 again in [MAMUT-routing-Rifki2020 #1](https://github.com/ANR-MAMUT/MAMUT-routing-Rifki2020/pull/1) and Rifki-13 (60 customers) Duration BKS in [MAMUT-routing-Rifki2020 #2](https://github.com/ANR-MAMUT/MAMUT-routing-Rifki2020/pull/2). All as a team with Bana Mohammad and Leen Qawas.
- **Junsik Back (SWANN)** ([GitHub](https://github.com/osteoclasts-arch)) improved the Ortec2022 MonoCost record for `00c5356f` by 20 seconds using local routing search with AI assistance for search and verification. [Issue #2](https://github.com/ANR-MAMUT/MAMUT-routing-Ortec2022/issues/2) · [Verification record](https://github.com/ANR-MAMUT/MAMUT-routing-Ortec2022/blob/066de02152306253299139e4e347cac667b2c299/contributions/2026-12-27-issue-2.json)
- **Luis Barbier (FRONTIER)** ([GitHub](https://github.com/luixbarbier-ship-it)) improved 55 Poryos2026 CVRP best-known solutions (BKS) in [#4](https://github.com/ANR-MAMUT/MAMUT-routing-Poryos2026/issues/4) using cyclic segment exchanges and dynamic programming within short route segments. In [#5](https://github.com/ANR-MAMUT/MAMUT-routing-Poryos2026/issues/5), he contributed 450 further BKS improvements. Of these, 400 solutions contain at least one new route and 11 recombine existing routes. His methods included route exchanges, set partitioning, reduced-cost enumeration and time-dependent arrival profiles. For the remaining 39 improvements, he identified and verified scenarios in which existing solutions by Florian Rascoussier (0nyr) improved the BKS. [Verification for #4](https://github.com/ANR-MAMUT/MAMUT-routing-Poryos2026/blob/dc03cf8ae4aaa6139ba4e0c116e32b4cdb495b22/contributions/2026-12-18-issue-4.json) · [Verification for #5](https://github.com/ANR-MAMUT/MAMUT-routing-Poryos2026/blob/dc03cf8ae4aaa6139ba4e0c116e32b4cdb495b22/contributions/2026-12-18-issue-5.json). In [#7](https://github.com/ANR-MAMUT/MAMUT-routing-Poryos2026/issues/7), he improved 121 TDVRP and 84 TDVRPTW records in three rounds. He first transferred plans and recombined published routes, then expanded the pool with splices and short reversals and used local search. His first submission included 44 transfers of complete plans by Adrien Pichon. The verification record preserves the credits for reused routes. [Route sources and verification for #7](https://github.com/ANR-MAMUT/MAMUT-routing-Poryos2026/blob/74a257f3a3080442344caf542e7217bd5bd8f309/contributions/2026-12-18-issue-7.json).
- **eulari** ([GitHub](https://github.com/eulari)) contributed 11 improved solutions using a solver written and run by AI coding agents. The verification records cover 5 improvements for [Ari2018](https://github.com/ANR-MAMUT/MAMUT-routing-Ari2018/blob/42c4fe21829085139e1dd7502c8e86ec73095d2e/contributions/2026-12-29-issue-1.json), 5 for [Blauth2024](https://github.com/ANR-MAMUT/MAMUT-routing-Blauth2024/blob/5c9cfb16c2c973222252e6739b5a8ef3434118f4/contributions/2026-12-29-issue-1.json) and 1 for [Lera2026](https://github.com/ANR-MAMUT/MAMUT-routing-Lera2026/blob/a743af5f6c3aa4559f9a93a7eeb7e56b23d6675b/contributions/2026-12-29-issue-2.json).
- **InfinitySpeed** ([GitHub](https://github.com/InfinitySpeed)) - Improved the Poryos2026 Euclidean CVRP best-known solutions for Lyon (500 customers, POI) and San Francisco (1,000 customers, POI) in [MAMUT-routing-Poryos2026 #3](https://github.com/ANR-MAMUT/MAMUT-routing-Poryos2026/issues/3). [Verification record](https://github.com/ANR-MAMUT/MAMUT-routing-Poryos2026/blob/dd11250a/contributions/2026-12-07-issue-3.json). Improved 13 Ortec2022 VRPTW MonoCost best-known solutions in [MAMUT-routing-Ortec2022 #1](https://github.com/ANR-MAMUT/MAMUT-routing-Ortec2022/issues/1). [Verification record](https://github.com/ANR-MAMUT/MAMUT-routing-Ortec2022/blob/517e231bac91d596b725aa8b66a47c88c2f4df73/contributions/2026-12-09-issue-1.json).
- **Bana Mohammad** ([LinkedIn](https://www.linkedin.com/in/banamohammad)) - Improved Rifki-10 (60 customers) Duration BKS ([verification record](https://github.com/ANR-MAMUT/MAMUT-routing-Rifki2020/blob/main/contributions/2026-11-04-issue-2.json)) and Rifki-11 (60 customers) Duration BKS in [MAMUT-routing-TDVRPTW-Rifki2020 #3](https://github.com/ANR-MAMUT/MAMUT-routing-TDVRPTW-Rifki2020/pull/3). Improved Rifki-10 again in [MAMUT-routing-Rifki2020 #1](https://github.com/ANR-MAMUT/MAMUT-routing-Rifki2020/pull/1) and Rifki-13 (60 customers) Duration BKS in [MAMUT-routing-Rifki2020 #2](https://github.com/ANR-MAMUT/MAMUT-routing-Rifki2020/pull/2). All as a team with Farah Abdallah and Leen Qawas.
- **Alexis Moret** ([GitHub](https://github.com/LBJLincoln)) improved 951 Lera2026 Duration records (480 TDVRP and 471 TDVRPTW) in [Lera2026 #1](https://github.com/ANR-MAMUT/MAMUT-routing-Lera2026/issues/1). He directed AI agents running ruin and recreate with annealing from solutions by Florian Rascoussier. [Verification record](https://github.com/ANR-MAMUT/MAMUT-routing-Lera2026/blob/582017b83024f7801d0c0c3963c5224dd91f944a/contributions/2026-12-27-issue-1.json).
- **Leen Qawas** ([LinkedIn](https://www.linkedin.com/in/leen-qawass-42a733222)) - Improved Rifki-10 (60 customers) Duration BKS ([verification record](https://github.com/ANR-MAMUT/MAMUT-routing-Rifki2020/blob/main/contributions/2026-11-04-issue-2.json)) and Rifki-11 (60 customers) Duration BKS in [MAMUT-routing-TDVRPTW-Rifki2020 #3](https://github.com/ANR-MAMUT/MAMUT-routing-TDVRPTW-Rifki2020/pull/3). Improved Rifki-10 again in [MAMUT-routing-Rifki2020 #1](https://github.com/ANR-MAMUT/MAMUT-routing-Rifki2020/pull/1) and Rifki-13 (60 customers) Duration BKS in [MAMUT-routing-Rifki2020 #2](https://github.com/ANR-MAMUT/MAMUT-routing-Rifki2020/pull/2). All as a team with Farah Abdallah and Bana Mohammad.
- **Touko Ursin** ([GitHub](https://github.com/toukoursin), [LinkedIn](https://linkedin.com/in/touko-ursin/)) - New BKS in [MAMUT-routing-Mamut2026 #2](https://github.com/ANR-MAMUT/MAMUT-routing-Mamut2026/pull/2)
- **vizzito** ([GitHub](https://github.com/vizzito)) - Improved Poryos2026 Lyon n1000 hyb CVRP/fastest BKS in [MAMUT-routing-Poryos2026 #2](https://github.com/ANR-MAMUT/MAMUT-routing-Poryos2026/issues/2).
